package org.discordia.notifications.application

import org.discordia.notifications.contract.MessageMentionsCreatedEvent
import org.discordia.notifications.contract.MessageMentionsCreatedPayload
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

/** One current external boundary: atomically project the bounded audience and its invalidations. */
fun interface MessageMentionsStore {
    fun record(payload: MessageMentionsCreatedPayload): Int
}

/** Missing local source projections are retryable even after the short listener retry round. */
class MentionProjectionLagException : RuntimeException("Mention projection is not synchronized")

/** Source identities contradict an existing owned projection; redelivery cannot repair them. */
class MentionIdentityConflictException : RuntimeException("Mention source identity conflict")

/**
 * Applies the audience in one transaction. PostgreSQL and unread-outbox writes either commit
 * together or roll back before AMQP acknowledgement; retrying a partial fan-out is therefore safe.
 */
@Service
@Profile("!migration")
class MessageMentions(private val store: MessageMentionsStore) {
    @Transactional fun handle(event: MessageMentionsCreatedEvent): Int = store.record(event.payload)
}
