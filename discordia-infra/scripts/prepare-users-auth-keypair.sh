#!/usr/bin/env bash
set -Eeuo pipefail

validate_keypair() {
  local key_directory="$1"
  local private_key="${key_directory}/private.pem"
  local public_key="${key_directory}/public.pem"
  local key_bits
  local private_mode

  if [[ ! -f "$private_key" || ! -f "$public_key" ]]; then
    echo "Users authentication keypair is incomplete." >&2
    exit 1
  fi
  private_mode="$(stat -c '%a' "$private_key")"
  if (( (8#$private_mode & 077) != 0 )); then
    echo "Users authentication private key must not be accessible by group or others." >&2
    exit 1
  fi
  if ! openssl pkey -in "$private_key" -check -noout >/dev/null 2>&1; then
    echo "Users authentication private key is invalid." >&2
    exit 1
  fi
  key_bits="$(
    openssl pkey -in "$private_key" -text -noout 2>/dev/null |
      sed -n 's/^Private-Key: (\([0-9][0-9]*\) bit.*/\1/p'
  )"
  if [[ -z "$key_bits" ]] || (( key_bits < 2048 )); then
    echo "Users authentication private key must be RSA with at least 2048 bits." >&2
    exit 1
  fi
  if ! openssl pkey -in "$private_key" -pubout 2>/dev/null | cmp -s - "$public_key"; then
    echo "Users authentication public key does not match the private key." >&2
    exit 1
  fi
}

generate_keypair() {
  local key_directory="$1"
  local parent_directory
  local temporary_directory

  if [[ -e "$key_directory" ]]; then
    validate_keypair "$key_directory"
    echo "Users authentication keypair is present."
    return
  fi

  parent_directory="$(dirname "$key_directory")"
  umask 077
  mkdir -p "$parent_directory"
  temporary_directory="$(mktemp -d "${parent_directory}/.users-auth-keypair.XXXXXX")"
  trap 'rm -rf -- "$temporary_directory"' RETURN

  openssl genpkey \
    -algorithm RSA \
    -pkeyopt rsa_keygen_bits:2048 \
    -out "${temporary_directory}/private.pem" >/dev/null 2>&1
  openssl pkey \
    -in "${temporary_directory}/private.pem" \
    -pubout \
    -out "${temporary_directory}/public.pem" >/dev/null 2>&1
  chmod 600 "${temporary_directory}/private.pem"
  chmod 644 "${temporary_directory}/public.pem"
  validate_keypair "$temporary_directory"

  if mv -T "$temporary_directory" "$key_directory" 2>/dev/null; then
    trap - RETURN
  else
    validate_keypair "$key_directory"
    rm -rf -- "$temporary_directory"
    trap - RETURN
  fi
  echo "Users authentication keypair is present."
}

if [[ $# -ne 2 || "$1" != "generate" ]]; then
  echo "Usage: prepare-users-auth-keypair.sh generate <directory>" >&2
  exit 1
fi

generate_keypair "$2"
