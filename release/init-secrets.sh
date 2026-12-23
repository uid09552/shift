#!/bin/sh
#
# Creates the env files of a stack from their .env.example templates and fills
# every empty secret in them with a random one. Values that are already set are
# never touched, so it is safe to run again.
#
#   init-secrets.sh [stack directory]     default: the directory of this script
#
# MCP_OAUTH_CLIENT_SECRET is one secret used in several files (Keycloak, the
# gateway, the agent), so all of them get the same value.
#
set -eu
umask 077
cd "${1:-$(dirname "$0")}"

SECRETS="MCP_OAUTH_CLIENT_SECRET GATEWAY_SESSION_SECRET NATS_PASSWORD KEYCLOAK_ADMIN_PASSWORD
KEYCLOAK_REALM_ADMIN_PASSWORD KEYCLOAK_REALM_VIEWER_PASSWORD"

# The leading letter keeps APISIX from reading an all-digit value as a number.
random() {
  printf 's%s' "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
}

# The value of $2 in file $1; nothing when it is unset or empty.
value() {
  sed -n "s/^$2=//p" "$1" | tail -n 1
}

files=""
for file in .env agent.env iam/.env; do
  if [ ! -f "$file" ]; then
    [ -f "$file.example" ] || continue
    cp "$file.example" "$file"
    echo "created $PWD/$file"
  fi
  files="$files $file"
done

for name in $SECRETS; do
  secret=""
  for file in $files; do
    [ -n "$secret" ] || secret=$(value "$file" "$name")
  done
  [ -n "$secret" ] || secret=$(random)

  for file in $files; do
    # Only files whose template lists the name use it.
    grep -q "^$name=" "$file.example" || continue
    current=$(value "$file" "$name")
    if [ -z "$current" ]; then
      grep -v "^$name=" "$file" > "$file.tmp" || true
      printf '%s=%s\n' "$name" "$secret" >> "$file.tmp"
      cat "$file.tmp" > "$file"
      rm "$file.tmp"
      echo "set $name in $PWD/$file"
    elif [ "$current" != "$secret" ]; then
      echo "WARNING: $name in $PWD/$file differs from the other files; it must be the same everywhere" >&2
    fi
  done
  if [ "$secret" = shift-gateway-secret ]; then
    echo "WARNING: $name is still the old published default. Change it in Keycloak and in the env files" >&2
  fi
done
