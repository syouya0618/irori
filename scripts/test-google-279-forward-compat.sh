#!/usr/bin/env bash
# #279 forward compatibility, on the job's disposable local DB only.
#
# Production gets #279's database before its code: `supabase db push`, then the merge deploys the
# code. Until that deploy, and again after any code rollback (the database is never rolled back),
# the #278 app, its one-way export and its import run against the #279 schema. This replays that
# combination:
#   1. the stack was started with the #279 migrations held back (the #278 schema); synthetic
#      #278-era data is seeded (scripts/compat-279/01-seed-278.sql);
#   2. the held migrations are applied the way `supabase db push` applies them, each file in one
#      transaction in version order, as the postgres role, but 20261205100001 is held once more:
#      02-after-279.sql checks what the migration made of the #278 data and reproduces, as a
#      control, the duplicate hazard 20261205100001 removes;
#   3. 20261205100001 is applied and 03-after-fix.sql replays the #278 writes (app as authenticated,
#      export and import as service_role), the rolled-back state and the resumption of sharing.
# Every check raises on failure (ON_ERROR_STOP), so the step fails on the first broken expectation.
#
#   scripts/test-google-279-forward-compat.sh <directory holding the #279 migrations>
#
# Never point this at a shared, linked or hosted database: it writes fixture rows and a schema.
set -euo pipefail

held="${1:?usage: $0 <directory holding the #279 migrations>}"
container="supabase_db_irori"
fix="20261205100001"
here="$(cd "$(dirname "$0")" && pwd)"

run_sql() {
  docker exec -i "$container" psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

shopt -s nullglob
# Glob expansion is sorted, so this is version order (the file names start with the version).
migrations=("$held"/*.sql)
if [ "${#migrations[@]}" -ne 4 ]; then
  echo "expected the four #279 migrations in $held, found ${#migrations[@]}" >&2
  exit 1
fi

# One file, one transaction (-1 applies to -f; "-f -" reads the file from stdin).
apply() {
  echo "applying $(basename "$1")"
  run_sql -1 -f - < "$1"
}

echo "== 1. #278 schema and synthetic #278 data"
run_sql -f - < "$here/compat-279/01-seed-278.sql"

echo "== 2. #279 migrations before $fix, as db push applies them"
for file in "${migrations[@]}"; do
  if [[ "$(basename "$file")" < "$fix" ]]; then apply "$file"; fi
done
run_sql -f - < "$here/compat-279/02-after-279.sql"

echo "== 3. $fix and the #278 replay"
for file in "${migrations[@]}"; do
  if [[ ! "$(basename "$file")" < "$fix" ]]; then apply "$file"; fi
done
run_sql -f - < "$here/compat-279/03-after-fix.sql"
echo "PASS: the #278 app, export and import run on the #279 schema"
