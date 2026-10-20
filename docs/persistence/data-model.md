# Global data model

[Persistence index](../persistence-design.md) · [System architecture](../system-architecture.md)

The business tables and four collections below are implemented. Arrows point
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
    federation["federated_identities<br/>PK id · FK user_id"]
    attempts["federated_login_attempts<br/>PK nonce digest · five-minute expiry"]
    blocks["user_blocks<br/>PK/FK blocker_user_id · blocked_user_id"]
    blocks -->|blocker / blocked| u
    federation --> u
    sess["sessions<br/>PK id · FK user_id"]
    reset["password_reset_tokens<br/>PK id · FK user_id"]
    audit["account_actions<br/>PK id · target / actor user IDs"]
    io["identity_outbox<br/>PK id · FK user_id"]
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
    mo["message_outbox<br/>_id = event_id · channel_id / metadata"]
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
    job["recovery_email_jobs<br/>PK source event_id · unique reset_id"]
    attempt["email_delivery_attempts<br/>PK id · FK job_id"]
    ack["channel_deletion_acks<br/>PK id · unique channel_id"]
    outbox["unread_publication_outbox<br/>logical scope IDs · epoch / revision"]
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
  class u,p,sess,reset,audit,io identityNode;
  class srv,mem,inv,cat,ch,role,perm,grant,ban,mute,transfer,deletion,co communityNode;
  class serverstream,stream,msg,mo historyNode;
  class activity,scope,reads,job,attempt,ack,outbox deliveryNode;
```

IDs are immutable UUIDs. Tombstones and historical references survive removal of
the source record; an arrow does not imply that record still exists. Outbox storage
and the Notifications channel-activity and membership consumers are implemented;
trusted-header per-channel read-progress persistence is implemented against the
Servers access provider and Communications committed-sequence contract, while
Gateway identity, DIS-99, DIS-150, and other cross-service effects remain pending.

The Notifications unread outbox points to server, channel, user, and membership
scopes with logical identifiers; it has no foreign keys to those records or to
the local activity/read-scope rows.

Exact fields, uniqueness, defaults and retention are linked from the owning pages:
[Users](users.md), [Servers](servers.md), [Communications](communications.md),
[Notifications](notifications.md). Optional product features are excluded.
