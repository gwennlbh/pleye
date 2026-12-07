#!/usr/bin/env bash
#
# Keeps a local TODO.md in sync with pleye's "tests to do" checklist for a branch.
#
# If TODO.md doesn't exist yet, this pulls the run's *unchecked* (i.e. failed)
# tests into it. If it already exists, the file is POSTed back to pleye, which
# re-syncs each test's checkbox to the current run and slots in any tests that
# started failing since - while preserving the file's order, links and any
# manual notes.
#
# Usage (bash):
#   source sync-todo.sh        # define sync_pleye_todo, then call it as often as you like
#   ./sync-todo.sh [options]   # or just run it directly
#
# The copy served by a pleye instance defaults --base-url to that instance;
# a standalone copy defaults to the production deployment.
#
# Options (all optional; defaults match sync-todo.ps1):
#   --base-url URL    pleye instance    (default: the production deployment)
#   --owner OWNER     repository owner  (default: the current repo's owner, via gh)
#   --repo REPO       repository name   (default: the current repo's name, via gh)
#   --branch BRANCH   branch to track   (default: the branch checked out in this directory)
#   --commit COMMIT   commit id, or "latest" finished run (default: latest)
#   --todo-path PATH  checklist file    (default: ./TODO.md)

sync_pleye_todo() {
	local base_url='https://pleye-biodimedia-data-terra.ai.meso.umontpellier.fr'
	local owner=''
	local repo=''
	local branch=''
	local commit='latest'
	local todo_path='TODO.md'
	local opt

	while [ $# -gt 0 ]; do
		opt="$1"
		case "$opt" in
			--base-url)  [ $# -ge 2 ] || { echo "sync_pleye_todo: $opt requires a value" >&2; return 2; }; base_url="$2"; shift 2 ;;
			--owner)     [ $# -ge 2 ] || { echo "sync_pleye_todo: $opt requires a value" >&2; return 2; }; owner="$2"; shift 2 ;;
			--repo)      [ $# -ge 2 ] || { echo "sync_pleye_todo: $opt requires a value" >&2; return 2; }; repo="$2"; shift 2 ;;
			--branch)    [ $# -ge 2 ] || { echo "sync_pleye_todo: $opt requires a value" >&2; return 2; }; branch="$2"; shift 2 ;;
			--commit)    [ $# -ge 2 ] || { echo "sync_pleye_todo: $opt requires a value" >&2; return 2; }; commit="$2"; shift 2 ;;
			--todo-path) [ $# -ge 2 ] || { echo "sync_pleye_todo: $opt requires a value" >&2; return 2; }; todo_path="$2"; shift 2 ;;
			*) echo "sync_pleye_todo: unknown option: $opt" >&2; return 2 ;;
		esac
	done

	# Owner/repo default to the current repository's GitHub name, via gh
	if [ -z "$owner" ] || [ -z "$repo" ]; then
		local name_with_owner
		name_with_owner="$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null)"
		case "$name_with_owner" in
			*/*)
				[ -n "$owner" ] || owner="${name_with_owner%%/*}"
				[ -n "$repo" ] || repo="${name_with_owner#*/}"
				;;
			*)
				echo "sync_pleye_todo: could not determine the current repository (gh not found, or not in a GitHub repository?) - pass --owner and --repo explicitly." >&2
				return 1
				;;
		esac
	fi

	if [ -z "$branch" ]; then
		branch="$(git branch --show-current 2>/dev/null)"
		if [ -z "$branch" ]; then
			echo "sync_pleye_todo: could not determine the current branch (not a git repository, or detached HEAD?) - pass --branch explicitly." >&2
			return 1
		fi
	fi

	if ! command -v curl >/dev/null 2>&1; then
		echo "sync_pleye_todo: curl is required" >&2
		return 1
	fi

	# Absolute path, so it works regardless of the caller's directory
	case "$todo_path" in
		/*) todo_full="$todo_path" ;;
		*)  todo_full="$PWD/$todo_path" ;;
	esac
	base_url="${base_url%/}"
	url="$base_url/$owner/$repo/branches/$branch/checklist.md"

	local tmp_out
	tmp_out="$(mktemp "${TMPDIR:-/tmp}/pleye-todo.XXXXXX")" || {
		echo "sync_pleye_todo: could not create a temporary file" >&2
		return 1
	}

	local request_url
	local method='Get'
	if [ ! -e "$todo_full" ]; then
		echo "TODO.md not found - pulling the unchecked checklist into it..."
		request_url="$url?commit=$commit&unchecked"
	else
		echo "TODO.md exists - re-syncing its checkboxes (and slotting in new failures)..."
		request_url="$url?commit=$commit"
		method='Post'
	fi

	# Capture the status code and the response body even on HTTP errors, so the error
	# text pleye sends back can be shown instead of writing a broken TODO.md.
	local status
	if [ "$method" = 'Post' ]; then
		if ! status="$(curl -sS -o "$tmp_out" -X POST -H 'Content-Type: text/markdown; charset=utf-8' --data-binary "@$todo_full" -w '%{http_code}' "$request_url")"; then
			echo "sync_pleye_todo: request failed: $request_url" >&2
			rm -f "$tmp_out"
			return 1
		fi
	else
		if ! status="$(curl -sS -o "$tmp_out" -w '%{http_code}' "$request_url")"; then
			echo "sync_pleye_todo: request failed: $request_url" >&2
			rm -f "$tmp_out"
			return 1
		fi
	fi

	if [ "$status" != '200' ]; then
		local body
		body="$(cat "$tmp_out")"
		echo "sync_pleye_todo: unexpected HTTP $status from pleye:" >&2
		printf '%s\n' "$body" >&2
		rm -f "$tmp_out"
		return 1
	fi

	mv "$tmp_out" "$todo_full" || { rm -f "$tmp_out"; echo "sync_pleye_todo: could not write $todo_full" >&2; return 1; }
	echo "Done: $todo_full"
}

# When executed directly (./sync-todo.sh), run the sync right away; when sourced
# (bash), only define the function. In bash, BASH_SOURCE[0] is the sourced
# file's path while $0 is the caller's - they match only when executing.
if [ "${BASH_SOURCE[0]-}" = "$0" ]; then
	sync_pleye_todo "$@"
fi