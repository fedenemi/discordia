#!/bin/sh

set -eu

exec java -jar /app/application.jar --spring.profiles.active=migration
