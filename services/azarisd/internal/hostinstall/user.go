package hostinstall

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

// Runner runs a command and returns its stdout. Tests fake it; the real one
// is exec.
type Runner func(ctx context.Context, name string, args ...string) ([]byte, error)

const dscl = "/usr/bin/dscl"

// preferredIDs is where _azarishost's uid/gid are looked for: below 500, so
// macOS treats it as a system account (no login window, no Users & Groups
// row), first in 450–499 and then 400–449, where Apple ships none today.
func preferredIDs() []int {
	ids := make([]int, 0, 100)
	for id := 450; id < 500; id++ {
		ids = append(ids, id)
	}
	for id := 400; id < 450; id++ {
		ids = append(ids, id)
	}
	return ids
}

// dsclAttrs parses `dscl . -read <record> <attr>…` output ("Key: value"
// lines) into a map.
func dsclAttrs(out []byte) map[string]string {
	attrs := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		k, v, ok := strings.Cut(line, ":")
		if ok {
			attrs[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return attrs
}

func readID(ctx context.Context, run Runner, record, attr string) (int, bool) {
	out, err := run(ctx, dscl, ".", "-read", record, attr)
	if err != nil {
		return 0, false
	}
	id, err := strconv.Atoi(dsclAttrs(out)[attr])
	return id, err == nil
}

// taken reports whether a record in table (/Users or /Groups) has attr = id.
func taken(ctx context.Context, run Runner, table, attr string, id int) (bool, error) {
	out, err := run(ctx, dscl, ".", "-search", table, attr, strconv.Itoa(id))
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(string(out)) != "", nil
}

func uidFree(ctx context.Context, run Runner, id int) (bool, error) {
	t, err := taken(ctx, run, "/Users", "UniqueID", id)
	return !t, err
}

func gidFree(ctx context.Context, run Runner, id int) (bool, error) {
	t, err := taken(ctx, run, "/Groups", "PrimaryGroupID", id)
	return !t, err
}

// idFree reports whether no user has uid id and no group has gid id.
func idFree(ctx context.Context, run Runner, id int) (bool, error) {
	u, err := uidFree(ctx, run, id)
	if err != nil || !u {
		return false, err
	}
	return gidFree(ctx, run, id)
}

// EnsureUser makes sure the hidden _azarishost account and its group exist
// and returns their ids. An account left by an earlier (partial) install is
// reused as it is.
func EnsureUser(ctx context.Context, run Runner, home string) (uid, gid int, err error) {
	user := "/Users/" + ServiceUser
	group := "/Groups/" + ServiceUser
	uid, haveUser := readID(ctx, run, user, "UniqueID")
	gid, haveGroup := readID(ctx, run, group, "PrimaryGroupID")
	if haveUser && haveGroup {
		return uid, gid, nil
	}
	if !haveGroup {
		id := 0
		if haveUser {
			// A user without our group: give the group the user's id if free.
			if free, err := gidFree(ctx, run, uid); err == nil && free {
				id = uid
			}
		}
		if id == 0 {
			if id, err = freeID(ctx, run); err != nil {
				return 0, 0, err
			}
		}
		for _, args := range [][]string{
			{".", "-create", group},
			{".", "-create", group, "PrimaryGroupID", strconv.Itoa(id)},
			{".", "-create", group, "RealName", "Azaris Host"},
			{".", "-create", group, "Password", "*"},
		} {
			if _, err := run(ctx, dscl, args...); err != nil {
				return 0, 0, fmt.Errorf("create group %s: %w", ServiceUser, err)
			}
		}
		gid = id
	}
	if !haveUser {
		id := gid
		if free, err := uidFree(ctx, run, id); err != nil {
			return 0, 0, err
		} else if !free {
			// The group's gid is taken as a uid by someone else.
			if id, err = freeID(ctx, run); err != nil {
				return 0, 0, err
			}
		}
		for _, args := range [][]string{
			{".", "-create", user},
			{".", "-create", user, "UniqueID", strconv.Itoa(id)},
			{".", "-create", user, "PrimaryGroupID", strconv.Itoa(gid)},
			{".", "-create", user, "RealName", "Azaris Host"},
			{".", "-create", user, "NFSHomeDirectory", home},
			{".", "-create", user, "UserShell", "/usr/bin/false"},
			{".", "-create", user, "Password", "*"},
			{".", "-create", user, "IsHidden", "1"},
		} {
			if _, err := run(ctx, dscl, args...); err != nil {
				return 0, 0, fmt.Errorf("create user %s: %w", ServiceUser, err)
			}
		}
		uid = id
	}
	return uid, gid, nil
}

// freeID is the first preferred id taken by neither a user nor a group, so
// the account's uid and gid can match.
func freeID(ctx context.Context, run Runner) (int, error) {
	for _, id := range preferredIDs() {
		free, err := idFree(ctx, run, id)
		if err != nil {
			return 0, err
		}
		if free {
			return id, nil
		}
	}
	return 0, fmt.Errorf("no free system uid/gid in 400–499 for %s", ServiceUser)
}
