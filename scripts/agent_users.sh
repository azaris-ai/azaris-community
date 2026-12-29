#!/bin/sh
# Adds the Unix users the agents run as (services/local/owners.go), more than
# anyone needs: agent_users.sh <letter> <first id - 1> <home> <shell>. A home
# that ends in the letter gets the number too. useradd takes minutes for this
# many. '*' in place of a password means that none works.
set -eu
awk -v letter="$1" -v base="$2" -v home="$3" -v shell="$4" 'BEGIN {
  OFS = ":"
  own = substr(home, length(home) - 1) == "/" letter
  for (n = 1; n <= 999; n++) {
    name = sprintf("%s%02d", letter, n)
    id = base + n
    print name, "x", id, id, "", own ? substr(home, 1, length(home) - 1) name : home, shell >> "/etc/passwd"
    print name, "x", id, "" >> "/etc/group"
    print name, "*", 20000, 0, 99999, 7, "", "", "" >> "/etc/shadow"
    print name, "!", "", "" >> "/etc/gshadow"
  }
}'
