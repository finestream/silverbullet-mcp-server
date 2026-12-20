# Change proposals

Status: **built** (2026-11-13): the tools of section 4 in [`src/tools.ts`](../src/tools.ts), the library of section 5 in [`library/`](../library). It records the design of change proposals: how an agent asks for a change to a page it may not write, and how a person reviews and applies it. The terms *user*, *person*, *agent* and *operator* are those of [security.md](security.md), section 1.

## 1. The problem

The access list ([security.md](security.md), section 4) usually gives agents write access to a part of a space only. An agent that finds something to change elsewhere needs a way to say so that a person can review as a diff and apply with one click, with the person's own rights.

With ITAM's decision workflow, give agents `r` on the workflow's folders (the default workflow uses `Decision/Drafts/`, `Decision/Approved/` and `Decision/Archive/`), or they cannot propose changes to drafts, nor see a decision once it is accepted.

A first version of this exists outside this repository, in the library *Utilities* of [finestream/silverbullet-libraries](https://github.com/finestream/silverbullet-libraries): a proposal is a page the agent writes by hand, with the target page in its frontmatter and pairs of fenced blocks, the text as it is and the text that replaces it. The library lists the open proposals, shows each as a diff and applies it. Reviewing a few dozen proposals written that way showed its limits:

| Observed | Cause |
|---|---|
| A line cannot be deleted without rewriting a neighbouring line | The parser does not see an empty replacement block |
| A page cannot be deleted or moved, and a new page cannot be put in its place | The format knows one operation, the text edit |
| Text that holds a line of four tildes cannot be proposed | A block ends at the first such line |
| A proposal's errors show only at review: a text that is not in the page, or is there twice, a missing block | Nothing tests a proposal when it is written; the agent cannot, because the dry run of `edit-note` needs `w` on the target |
| Changes to the frontmatter are hard to read in the review | The formatted view leaves the frontmatter out |
| The applied result is not checked by the write filter before it is in the page | *Apply* writes in the person's browser, past this server |

Two more facts shape the design. People do not write proposals: a person who may write the page edits it. And the one thing a person changes in a proposal before applying it is the new text, never the text it replaces.

## 2. Goals

1. A proposal can say every change an agent may want where it has no write access: edit a page, delete it, move it, and put a new page in its place.
2. A proposal that reaches a person can be applied, unless its target changed in the meantime.
3. The person reviews a diff, and can change the result before accepting it.
4. Making a proposal and applying it are built, tested and released together.
5. No new right: the server still writes only where the access list allows, and applying stays a person's act.

## 3. Decisions

| Topic | Decision |
|---|---|
| Creation | Agents create proposals **only through tools of this server**, which test the change against the target and write the proposal page as the agent's user. Nobody writes a proposal page by hand |
| Review and apply | A **library shipped by this repository**, installed in the space by the operator like any other library. It lists, shows, applies and rejects proposals in the person's browser |
| The server and `Library/` | The server **writes nothing into `Library/`**. It reads the installed library's version and refuses the proposal tools while the library is missing or does not match |
| Format | The proposal page's format is **internal** to this repository: the tools write it, the library reads it, and it may change with any release |
| An edit | Stored as **pairs of expected text and replacement** with the number of expected matches, exactly as the agent gave them to the tool. A replacement may be empty |
| Actions | A proposal does **one action on one page**: `edit`, `delete` or `move` |
| Several pages | Several proposals with the same **group** (a free label the agent gives, for example the number of the task the change belongs to); the review handles a group as one batch |
| A new page | The agent writes the page where it may write, and proposes to **move** it. No action carries a page's text |
| Frontmatter | Edited **as text**, like the body; the review shows it |
| Stale | An edit is stale when an expected text no longer occurs as often as expected. A `delete` or `move` of a page that changed after the proposal was written **says so and can still be applied** |
| Changing a proposal | The person changes **the result, not the proposal**: a working copy of the target with the proposal applied, edited as a page |

## 4. The tools

Five tools, beside the ten the server has. None writes the target. Three make a proposal; the two that change or withdraw one follow [below](#changing-and-withdrawing-a-proposal).

| Tool | Arguments | What it checks |
|---|---|---|
| `propose-edit` | Those of `edit-note` (`filename`, `edits` with `oldText`, `newText` and `expectedMatches`, `expectedRevision`), a reason, a name for the proposal and, optionally, a group | The target is at that revision; every old text occurs as often as expected; no two edits overlap; the resulting page passes the write filter |
| `propose-delete` | `filename`, `expectedRevision`, the reason, the name, the group | The target exists at that revision |
| `propose-move` | `filename`, `expectedRevision`, the new name, the reason, the name, the group | The target exists at that revision; nothing exists under the new name |

* **Rights.** `r` on the target (and on a move's new name, so that whether a page exists is told only where the agent may read), and `w` on the proposal page, which is written under the folder the operator configured for proposals (`MCP_PROPOSALS_DIR`, default `Proposals/`, the library's default). An agent that may write the target itself is told to use `edit-note`, and one that may delete it, `delete-note`; a move is proposed even by an agent that could write both names, since no tool of the server renames a page with its links.
* **Places.** The target and a move's new name are pages, outside `Library/` and, on SilverBullet 2, `CONFIG` (a page moved there would become code), outside the proposal folder and outside the folder of the working copies (`MCP_WORKING_COPIES_DIR`, default `Working copies/`, the library's default), where the library applies nothing. Neither folder may lie in `CONFIG` or `Library/`, where the write filter does not apply; the server does not start otherwise.
* **An old text that occurs several times** is refused, with the number found, as `edit-note` does. The agent either gives that number as `expectedMatches`, and every occurrence is replaced, or widens the text until it occurs once.
* **The answer** is the proposal page's name and the diff of the change, as the dry run of `edit-note` returns it. For a `delete` the diff removes the whole page; for a `move` it adds the whole page, under the new name.
* **The page is written as the agent's user**, through the same route as `create-note`, so SilverBullet's history shows who proposed what.
* **A second proposal on lines an open proposal already changes** cannot be made against the target as it is; it waits until the first is applied. The tools do not chain proposals.

### Changing and withdrawing a proposal

Two more tools, for a proposal that is still open: its page exists and has no `outcome` (a person's *Apply*, *Accept* and *Reject* delete the page or set one).

| Tool | Arguments | Effect |
|---|---|---|
| `update-proposal` | `name`, `expectedRevision` of the target, optionally `reason`, `group`, `edits` (an edit) or `newName` (a move) | Rewrites the page under the same name with the new content, re-tested against the target as the propose tool tests it, and sets `updated`. With nothing else given it rebases the proposal onto the target's new revision |
| `withdraw-proposal` | `name`, optionally `reason` | Deletes the page where the user has `d` on it; otherwise keeps it with `outcome: withdrawn` (the reason joins the proposal's reason) |

* **Only the author.** The tools write `author` (the user's name) into every proposal page. Another user's call is refused, as is a page without an author (one written before this field). The field is not a security boundary against someone who may write the proposal folder by hand, who could write any page there; it keeps agents with the tools from touching each other's proposals.
* **Open only.** A proposal that was applied, rejected or withdrawn, or that does not exist, is refused with that reason.
* **No lost update.** The rewrite or deletion is conditional on the page being as it was read, so a person who accepted or rejected the proposal in between is not overridden.
* **The format** gains the optional keys `author`, `updated` and `outcome` and stays at `format: 1`; the library ignores `author` and `updated`, and lists only proposals whose outcome is open, as it does for those it could not delete.

## 5. The library

The library lives in this repository and is released with the server. It is code, so it is installed under `Library/` by the operator ([space-guidelines.md](space-guidelines.md)); the server never writes it. The operator installs and updates it with the Library Manager: the repository index of [finestream/silverbullet-libraries](https://github.com/finestream/silverbullet-libraries) (`REPO.md`) lists it with a link to `library/Proposals.md` here, so *Library: Install* offers it and *Library: Update* takes a new version. The version bump of a release carries the page's new version, so from the release on, `main` holds the page the server of that release checks for; a library change merged after a release shows up as an update before the server's next version. Its functions go on the allowlist like any other library's.

* **The list** shows the open proposals: target, action, group and state. *Apply all* applies those of a group, or all of them, after one confirmation that names the targets; a proposal that could not be read when the list was drawn is not applied this way.
* **The review** of a proposal shows its reason and the change as a diff of the target as it is now against the target with the proposal applied: *formatted* (the page as it will look, changed lines struck through or highlighted) or as *text* (source lines, changed words highlighted). The frontmatter is shown before and after when the change touches it. A `delete` shows the page and the pages that link to it; a `move` shows both names, the pages whose links are rewritten and the page itself, formatted or as text. The same review is docked at the top of every proposal page (a page of the proposal folder that the library can read as a proposal).
* **Apply** writes with the rights of the person who clicks. It reads the proposal and the target again and runs the stale check first. Every button is bound to what the person was shown: the proposal page, its action and target, and the target (and working copy) as shown. When any of them changed in the meantime, the action is refused and the review drawn again, so an agent cannot swap a proposal between the review and the click.
* **The proposal folder** is set in the library to the folder the operator configured for proposals in the server. Only pages in it that carry the proposal tag are listed or rejected, and only those that also carry the target's revision, with a target (and new name) outside this folder and the folder of the working copies, can be applied; the working copies live in a folder of their own outside it, which agents may not write. Applying a `delete` deletes the page; applying a `move` renames it and updates the links to it.
* **Edit** creates a working copy: the target with the proposal applied, as a page the person edits in the editor. A bar of buttons above it offers *Accept* (write the working copy to the target, after checking that the target did not change since the copy was made), *Revert to proposal* (build the working copy again), *Preview* (the review's diff, against the working copy) and *Reject*. The proposal itself is not rewritten. There is no working copy for `delete` and `move`; on a `move`, *Edit* opens the target itself (a later *Apply* then follows the rule for a page that changed after the proposal was written).
* **After *Apply*, *Accept* or *Reject*** the proposal page and its working copy are deleted, and the review goes on to the next proposal of the batch. A proposal page that cannot be deleted is kept with its outcome (`outcome: applied` or `outcome: rejected`) in its frontmatter; once the change is made, *Apply* and *Accept* do not report a failure to close the proposal as a failed apply.
* **A raised `version` on a decision record makes a new version.** The server has no tool for it: the signal is the raised `version` in the proposal's text. Before *Apply* writes an edit, and before *Accept* writes the working copy, the library calls `ITAM.versionPlan(target, old, new)` if the space's ITAM library provides it (`new` is the text that would be written). `nil` writes the page as before. A plan makes the library call `ITAM.newVersion(target, { text = new })` instead of `space.writePage`, which archives the old version (status `superseded`) and sets `date` and `supersedes`, and then closes the proposal as before. `{ refuse }` makes the apply return false with that reason: nothing is written and the proposal stays open. The library holds no rule of its own (the tag, the fields, the archive folder and the archive name all come from ITAM), and without ITAM, or without these two functions, it behaves as it did. Every other check runs first (the binding, stale, the working copy, the changed page), so a plan is never applied without a person having seen it: the review says "Applying also archives version n as <archive> (status superseded) and sets date and supersedes" and shows the frontmatter as it will be, or gives the refusal and *Apply* refuses; *Apply all* and *Apply group* leave a proposal with a plan out and list it, as they do a changed delete or move. If the step fails at apply time (the archive name was taken after the review), *Apply* returns false, the page is unchanged and the proposal stays open.
* **Under ITAM's decision workflow, applying starts a draft of the next version.** With `dr.workflow` set, ITAM may answer a plan of a new kind, `{ transition, label, from, to, draft, question, text }`, next to the plan above (`{ from, to, archive }`). The library tells them apart by their fields only (`transition` versus `archive`) and holds no rule about tags, states, transitions, folders or seals. With such a plan `ITAM.newVersion(target, { text = new })` makes the draft and returns its name, or nil and the reason; nil refuses the apply with that reason, nothing is written by the library and the proposal stays open. The review says "Applying runs <label>: version <from> stays in force and a draft of version <to> (<draft>, or "a new draft") gets the proposed text." and shows the frontmatter of `plan.text`; the notification after *Apply* names the draft page and the proposal is closed as applied. ITAM decides each case and the library only shows it: a decision that is a draft is applied in place (ITAM answers nil); a decision in `proposed`, or in another sealed state that is not in force, is refused with ITAM's reason; a decision in force that the person may not modify, or that has a draft open, is refused with the reason of the transition's condition, which names the open draft. *Apply all* and *Apply group* leave out every proposal with a plan of either kind, or with a refusal, and list each with its reason. *Accept* behaves as *Apply*, with the working copy's text. Without ITAM, without a workflow, or with an ITAM release that lacks this, nothing changes.
* **The batch** is the open proposals of one group, in the order of the list; the position shown (*5 / 20*) counts those already applied or rejected in the person's browser, so it does not shift while the batch is worked through.
* **Nothing runs before a person applies.** Everything an agent wrote is inside a fenced block on the proposal page, the reason included, so nothing of it is live there. The formatted view is rendered by SilverBullet's own Markdown renderer, which shows `${…}` as text, and then loses styles, style sheets, embedded documents and remote images (taken out before rendering, and the result sanitized in a document of its own, so none is ever requested), so a proposal can neither paint over the change nor tell that its review is open; when the page holds HTML, the review opens on the text view. The working copy is a page like any other, bound by the index-time transform ([security.md](security.md), section 10).

## 6. What follows

* A proposal made through the tools was applicable when it was made, and its result passed the write filter. It can still go stale before it is applied.
* While a person edits a working copy, that page exists beside its target with the same tags and frontmatter, and appears in queries.
* The space needs the library in the version the server expects. The scan reads the version and the proposal format from the frontmatter of `Library/Finestream/Proposals`; the report page says when the library is missing or does not match, and only the proposal tools are refused: reading, writing and rendering go on.
* The two folders are set twice, in the server and in the library's configuration, and the server cannot see the library's: the operator sets the same folders in both.
* The library *Utilities* keeps no proposal code once this library exists.
* Two things the library relies on are asserted by its tests in [`test/library/`](../test/library): that a page can be renamed from Space Lua with its links updated, and that a library can show a widget above the pages of one folder only.

## 7. Alternatives rejected

* **A unified diff as the stored form.** It is derived from what the agent gave and the server tested, where pairs are stored as given; and it depends on the unchanged lines around a change, so it goes stale when one of those changes. Being a standard format buys nothing where only this repository's code reads it.
* **A full copy of the target as the stored form.** Without a base revision it overwrites what changed in between; with one, any change of the target makes the proposal stale.
* **Operations inside an edit** (`delete`, `insert-after`). An empty replacement, and a replacement that repeats its anchor, say the same.
* **Key operations for the frontmatter** (set this key to that value). A second way to apply a change, for something text pairs already do; what was missing was the review showing the frontmatter.
* **Several targets in one proposal.** It would be applied page by page anyway, and a proposal applied to some of its pages needs a state of its own.
* **A `create` action that holds the new page's text.** The page itself, where the agent may write, can be read, rendered and edited before it is moved; text inside a proposal cannot.
* **Agents write the proposal page themselves**, in a documented format. Nothing tests the proposal before a person sees it.
* **Only a dry run of `edit-note` that needs no write access.** It tests the change but not the page the agent writes afterwards, and relies on the agent doing both.
* **The review code stays in a library of another repository.** The format becomes a contract between two repositories with two release cycles.
* **The server writes its library into `Library/`.** Code there runs in the browser of every person who opens the space, with that person's rights, so a fault in the server would become code run as that person; and the server would need write access to the place the model reserves for persons ([security.md](security.md), section 2).
* **The server applies proposals.** Applying is a person's act with the person's rights; the server acts for agents only.
* **Tracked changes shown in the editor while the person types.** Removed text cannot be shown inside an editable page, and colouring the editor's text is not something a library can rely on across SilverBullet releases.
