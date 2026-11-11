# Global data model

[Persistence index](../persistence-design.md) · [System architecture](../system-architecture.md)

The representative business tables and six collections below are implemented. Arrows point
from referencing records to their source: **solid = internal SQL FK**;
**dotted = logical reference, never a cross-database FK**. Representative external
references are shown; repeated server IDs and actor references are omitted for clarity.
MongoDB relationships are enforced by application transactions, not FKs.

```mermaid
flowchart LR
  subgraph identity["Users · PostgreSQL"]
    direction TB
    u["users<br/>PK id"]
    p["profiles<br/>PK/FK user_id"]
    sess["sessions<br/>PK id · FK user_id"]
    reset["password_reset_tokens<br/>PK id · FK user_id"]
    audit["account_actions<br/>PK id · target / actor user IDs"]
    io["identity_outbox<br/>PK id · FK user_id"]
    activityDay["user_activity_days<br/>PK UTC day + user_id · retained activity"]
    activityCoverage["user_activity_coverage<br/>singleton · rollout timestamp"]
    activityDay -. historical user_id .-> u
    p --> u
    sess --> u
    reset --> u
    audit -->|target / nullable actor| u
    io --> u
  end

  subgraph community["Servers · PostgreSQL"]
    direction TB
    srv["servers<br/>PK id"]
    mem["memberships<br/>PK id · server_id / user_id"]
    membershipDay["server_membership_days<br/>PK server_id + UTC day · closing member count"]
    membershipDay --> srv
    inv["invitations<br/>PK id · FK server_id"]
    cat["categories<br/>PK id · FK server_id"]
    ch["channels<br/>PK id · server_id / category_id"]
    role["roles<br/>PK id · FK server_id"]
    perm["role_permissions<br/>PK role_id + permission"]
    grant["membership_roles<br/>PK membership_id + role_id"]
    ban["server_bans<br/>PK id · server_id / user_id"]
    mute["member_mutes<br/>PK id · server_id / membership_id"]
    transfer["ownership_transfers<br/>PK id · retained target_membership_id"]
    deletion["channel_deletions<br/>PK channel_id · retained tombstone"]
    co["community_outbox<br/>PK id · FK server_id"]
    mem --> srv
    inv --> srv
    cat --> srv
    ch --> srv
    ch -->|same server; optional| cat
    role --> srv
    perm --> role
    grant -->|same server| mem
    grant -->|same server| role
    grant --> srv
    ban --> srv
    mute --> srv
    mute -->|membership incarnation| mem
    transfer --> srv
    deletion --> srv
    co --> srv
    srv -->|owner; deferred FK| mem
    srv -->|default role; deferred FK| role
    transfer -. retained incarnation .-> mem
    deletion -. retained ID after removal .-> ch
  end

  subgraph history["Communications · MongoDB"]
    direction TB
    serverstream["server_streams<br/>_id = server_id · deletion fence / purge receipt"]
    stream["channel_streams<br/>_id = channel_id · sequence / deletion fence"]
    msg["messages<br/>_id · channel_id / author_id / sequence"]
    mo["message_outbox<br/>_id = event_id · channel_id / metadata<br/>or content-free DM push fact"]
    metricDays["usage_metric_days<br/>_id = UTC midnight · sent-message aggregate"]
    metricCoverage["usage_metrics_state<br/>singleton · rollout timestamp"]
    stream -. server_id .-> serverstream
    msg -. channel_id .-> stream
    mo -. channel_id .-> stream
    mo -. message-created payload only .-> msg
  end

  subgraph delivery["Notifications · PostgreSQL"]
    direction TB
    activity["channel_activity<br/>PK channel_id · sequence / deletion fence"]
    scope["membership_read_scopes<br/>PK membership_id · server_id / user_id"]
    reads["channel_reads<br/>PK membership_id + channel_id"]
    mutes["notification_mutes<br/>PK membership + type + scope · personal silence"]
    mentions["channel_mentions<br/>PK membership + channel · pending high-water"]
    preferences["notification_preferences<br/>PK membership + type + scope · alert mode"]
    notificationHistory["notification_history<br/>PK membership + message · unique user/message · expiry"]
    pushDevices["push_devices<br/>PK installation_id · unique token · user / session"]
    pushDeliveries["push_deliveries<br/>PK installation + message · short-lived queue"]
    job["recovery_email_jobs<br/>PK source event_id · unique reset_id"]
    attempt["email_delivery_attempts<br/>PK id · FK job_id"]
    ack["channel_deletion_acks<br/>PK id · unique channel_id"]
    outbox["unread_publication_outbox<br/>logical scope IDs · epoch / revision"]
    mutes -->|same server · membership cascade| scope
    mentions -->|same server| scope
    mentions -->|same server| activity
    preferences -->|same server · membership cascade| scope
    notificationHistory -->|same server · membership cascade| scope
    notificationHistory -->|same server| activity
    pushDeliveries -->|device cascade| pushDevices
    pushDeliveries -->|mention membership cascade| scope
    reads -->|same server| scope
    reads -->|same server| activity
    attempt --> job
    ack --> activity
    outbox -. "channel scope · no FK" .-> activity
    outbox -. "membership scope · no FK" .-> scope
  end

  mem -. user_id .-> u
  msg -. author_id .-> u
  stream -. channel_id .-> ch
  scope -. membership_id .-> mem
  activity -. channel_id .-> ch
  job -. reset_id .-> reset
  job -. source event_id .-> io

  classDef identityNode fill:#e7f0ff,stroke:#3465a4,color:#183153;
  classDef communityNode fill:#e6f4ea,stroke:#287a45,color:#153b24;
  classDef historyNode fill:#fff4d6,stroke:#b7791f,color:#553c13;
  classDef deliveryNode fill:#f3e8ff,stroke:#8054a6,color:#3d2259;
  class u,p,sess,reset,audit,io,activityDay,activityCoverage identityNode;
  class srv,mem,inv,cat,ch,role,perm,grant,ban,mute,transfer,deletion,co communityNode;
  class serverstream,stream,msg,mo,metricDays,metricCoverage historyNode;
  class activity,scope,reads,job,attempt,ack,outbox,mentions,preferences,notificationHistory deliveryNode;
```

Domain IDs are immutable UUIDs; metric day/singleton keys are explicit. Tombstones and historical references survive removal of
the source record; an arrow does not imply that record still exists. Outbox storage
and the Notifications channel-activity and membership consumers are implemented;
trusted-header per-channel read-progress persistence is implemented against the
Servers access provider and Communications committed-sequence contract, while
Gateway identity, DIS-99, DIS-150, and other cross-service effects remain pending.

The Notifications unread outbox points to server, channel, user, and membership
scopes with logical identifiers; it has no foreign keys to those records or to
the local activity/read-scope rows.

Pending mention high-waters and alert modes are distinct from recent creation history. The
[history contract](../contracts/notification-history-v1.md) defines the content-free V7 ledger,
current visibility/incarnation checks, expiry and bounded purge before acknowledgement. DM text and
received metadata remain in Communications; the client center combines owner reads through Gateway.

Exact fields, uniqueness, defaults and retention are linked from the owning pages:
[Users](users.md), [Servers](servers.md), [Communications](communications.md),
[Notifications](notifications.md). Other deferred optional product features are excluded.

Global metric records follow the [metric contract](../contracts/global-metrics-v1.md).
Users retains one validated user/day plus immutable coverage and reuses stored
session creation for sign-ins. Communications increments its content-free daily
aggregate in the message transaction; scoped purges never reference that collection.
The singleton coverage records distinguish missing history from known zeros.
