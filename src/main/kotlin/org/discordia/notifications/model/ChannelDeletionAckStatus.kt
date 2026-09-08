package org.discordia.notifications.model

enum class ChannelDeletionAckStatus {
    pending,
    published,
    failed;

    companion object {
        val PENDING: ChannelDeletionAckStatus = pending
        val PUBLISHED: ChannelDeletionAckStatus = published
        val FAILED: ChannelDeletionAckStatus = failed
    }
}
