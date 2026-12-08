#!/usr/bin/env bash
set -euo pipefail
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
owner='33333333-3333-3333-3333-333333333333'
run() {
  psql -X -qAt -v ON_ERROR_STOP=1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','$owner',true) as ignored \\gset
select public.lsp_us_stage_transition($1)->>'status';
commit;
SQL
}
run "'enqueue','concurrent','book','tmdb:movie:900','hd1','event1'" > "$tmp/a"
run "'enqueue','concurrent','book','tmdb:movie:900','kp1','event1'" > "$tmp/b"
grep -qx pending "$tmp/a"
grep -qx pending "$tmp/b"
run "'claim','concurrent','book','tmdb:movie:900',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'" > "$tmp/c" &
p1=$!
run "'claim','concurrent','book','tmdb:movie:900',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'" > "$tmp/d" &
p2=$!
wait "$p1"
wait "$p2"
printf 'busy\nleased\n' > "$tmp/expected"
cat "$tmp/c" "$tmp/d" | sort > "$tmp/actual"
diff -u "$tmp/expected" "$tmp/actual"
test "$(psql -X -qAt -v ON_ERROR_STOP=1 -c "select count(*) from lsp_universal_stage.delivery where owner_id='$owner'")" = 1
test "$(psql -X -qAt -v ON_ERROR_STOP=1 -c "select count(*) from lsp_universal_stage.source_event where owner_id='$owner'")" = 2
echo 'PASS two real concurrent PostgreSQL clients, one destination lease, two source receipts'
