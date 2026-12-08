---
synthetic: true
---
# Test space

The index of the test environment's space: synthetic pages only, wiped with the environment. Nothing here comes from a real space.

Pages: ${#query[[from p = index.tag "page" where not string.startsWith(p.name, "Library/") select p.name]]}

## Services
${query[[from s = index.tag "service" order by s.name select {name = s.name, purpose = s.purpose}]]}
