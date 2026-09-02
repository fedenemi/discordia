package org.discordia.notifications

import org.springframework.boot.fromApplication
import org.springframework.boot.with


fun main(args: Array<String>) {
    fromApplication<NotificationsApplication>().with(TestcontainersConfiguration::class).run(*args)
}
