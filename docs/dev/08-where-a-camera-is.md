# Where a Camera Is — the four stores, and which one answers

Read this before you add a column, a table or a JSON key that says where a camera is.
There are already four places that look like an answer, and only one of them is one.
This page exists because the real answer has been re-derived from the source twice in one
week, by two people, each of whom then had to prove to themselves that the other three
were not it.

Nothing here proposes a rename, a migration or a new store. It is a map of what is
already there.

---

## 1. The one answer, in one table

| Store | What it actually is | Does it answer "where is this camera"? |
|---|---|---|
| `sites` → `camera_groups` → `cameras` | The building, the recorder, the channel | **Yes. This chain is the answer.** |
| `spaces` / `space_cameras` | An occupancy unit, and an overlap group | No — it answers "how many people are in this room" |
| `cameras.config.detection_zones` | A polygon drawn on a picture | No — it is part of a picture |
| face service `cameras.zone` | A dead column | No — nothing has written it since the service shipped |

**A camera's place is the name of its site; failing that, the name of its recorder;
failing that, nothing at all.** It is resolved where the answer leaves the gateway, in
the same account-scoped query that resolves the camera's name, and it is stored nowhere.

---

## 2. The one rule

> A journey stop's place is read, never written. `attachCameraNames`
> ([`backend/src/controllers/personTracker.controller.js`](../../backend/src/controllers/personTracker.controller.js))
> resolves it in the same query as the camera's name, scoped to the signed-in account,
> as `group.site.name || group.name || null`. No feature stores a copy.

Three properties of that rule each prevent a specific failure, and all three have to hold
or the place is worse than no place at all:

**One query per response.** A journey is dozens of stops. A lookup per stop makes the
page's cost grow with how far the person walked. The query is `monitorId IN (...)` over
the whole response — stops and timeline together, in one round trip.

**Scoped to the caller.** `monitor_id` is unique per *user*, not globally: the unique
index on `cameras` is `user_id + monitor_id`, so two accounts can legitimately hold the
same id. An unscoped join hands one tenant the other tenant's camera name and site. That
is a disclosure, not a cosmetic bug.

**Site first, recorder second, nothing third.** Both joins are LEFT joins
(`required: false`). A camera on no recorder, and a recorder under no site, must still
come back with their *names* — an inner join would silently drop those rows and the stop
would lose its name as well as its place. Where nothing is set the field is **removed
from the response**, not set to `''` and not set to a placeholder. An empty string renders
as a blank label, which reads as a camera with no site; an absent field makes the page say
"No site set" with a link to camera setup, which is the truth and is actionable.

**Why read and not write.** The place is read from the tables the operator already edits,
at the moment the answer leaves. Re-group a camera and its label moves with it on the next
journey. No stale copy survives anywhere, because no copy was ever made. A stored
`camera_place` would be a cache with no invalidation path and no owner.

**Why this chain and not another.** It is exactly what the person tracker already walks on
the client (`group.siteId` → site name, else the group's own name). The two screens
describe the same sightings. Resolving it differently in the gateway would let one
person's two screens print two different places for one sighting, which is unfalsifiable
from the outside — neither screen is visibly wrong.

---

## 3. `sites` → `camera_groups` → `cameras` — the chain that answers

This is one chain, not two stores. `camera_groups` is the recorder a camera is a channel
of; `sites` is the building that recorder stands in, and it is optional
(`camera_groups.site_id` is nullable — NULL means legacy or single-site).

**What `camera_groups` means.** A **recorder** — an NVR or DVR. The model is explicit
about it: `host`, `port`, `httpPort`, `username`, `password` (AES-256-GCM at rest),
`deviceType`, `totalChannels`, `s3Folder`. Its `name` answers "which part of the building"
only because people name recorders after places: "Office 13", "Warehouse A". That is a
human habit the product leans on, not a guarantee the schema makes. There is also a free-text
`location` column and lat/long on the group, which are not part of the place chain.

**What `sites` means.** The physical location: name, address, **timezone**, lat/long,
default settings inherited downward. Timezone is the one thing only a site can give —
occupancy's business day and operating hours read it.

**Who writes them.** The operator, in Camera setup → **Sites** and Camera setup →
**Devices**. (The tab is called Devices, not Groups — the UI word for `camera_groups`.)
Two code paths write a group: `cameraGroup.controller.js` behind that screen, and the bulk
importer (`bulkImport.controller.js`). Device probing (`deviceProbe.controller.js`) only
*reads* groups — it discovers channels on a recorder that already exists.

**Who reads them.**
- **Camera Status** (`cameraHealth.controller.js`) — returns `groupName`, `siteId`,
  `siteName` per camera and filters on them.
- **The person tracker's "Site → Camera" label**, on the client.
- **A journey stop's `camera_place`**, since chapter 30 prompt E — see §2.
- Recording retention, stream quality and S3 foldering, which **inherit down the chain**:
  a camera's own `retentionDays` wins, else the group's, else the site's, else the global
  default. Same for `streamQuality`.
- Stream routing: `sites.id` picks which Stream Service instance serves a camera
  (`StreamServer.siteId`).

**What it is NOT for.** It is not an occupancy unit. Do not fuse counts across a recorder
or sum them across a site — a recorder is a box with ports, and two cameras on one
recorder may well be watching the same hall. That is what `spaces` is for (§4). Do not
read `camera_groups.name` as a place anywhere a site might exist: use the full chain, or
two screens will disagree.

---

## 4. `spaces` / `space_cameras` — the occupancy unit and the overlap group

**What it means.** A `space` is a **room** — hall, floor, entrance, queue. It is the unit
occupancy is measured, alerted and reported on, and it carries `capacity`, `areaSqm`,
`operatingHours`, and a declared DPDP `purpose`. `space_cameras` says which cameras
measure it and, crucially, **how their counts combine**.

**It is two things at once, and that is the point.** `space_cameras.overlap_group` is read
by [`backend/src/services/occupancy/fuse.js`](../../backend/src/services/occupancy/fuse.js) as:

```
space_count = Σ over overlap groups g ( max(count × weight over cameras in g) )
```

Cameras in the same overlap group **see the same people**, so they MAX: a hall covered by
two cameras reading 12 and 14 holds 14 people, not 26. Cameras with no group cover
disjoint areas, so each becomes its own group and they SUM. Reliability propagates with
the count — `measured`, `partial` (a lower bound), `stale`, `unknown` — and the invariant
is that no usable reading gives **NULL, never 0**.

**Who writes it.** Only the operator, in Camera setup → **Areas**, behind the `headcount`
feature. Overlap is **never inferred**, by deliberate decision, because the failure is
asymmetric: a wrong "they overlap" *hides* people (the room reports the larger camera and
ignores the rest), while a wrong "they do not" only double-counts. Only one of those
empties a room on paper that is full in fact.

**Who reads it.** Occupancy fusion, capacity alerts, occupancy reports and usage trends.
Nothing else.

**What it is NOT for.** It is **not a place a camera is in**, and it has nothing to do with
journeys. A space is a measurement unit that a camera is a *member* of — a camera can
belong to several spaces, and most cameras belong to none. Do not resolve a journey stop's
place from `spaces`: most stops would get nothing, and the ones that got something would
be naming a counting unit rather than a location. It works, and it is unrelated.

Why it is not simply `camera_groups`: a room spanning two recorders, or a recorder covering
four rooms, breaks that reuse. That is stated in the `Space` model's own header, and it is
the same case that would make this page wrong — see §7.

---

## 5. `cameras.config.detection_zones` — a polygon on a picture

**What it means.** Shapes drawn on one camera's image, in normalised coordinates: where
the AI pipeline looks for faces and bodies. Shape is `polygon`, `box` or `line`, with an
`applyTo` of `face`, `person` or both.

**Who writes it.** The operator, in the **Detection areas** editor. The gateway normalises
to at most 8 shapes (`normalizeDetectionZones` in `ai.controller.js`) and forwards them to
the AI service, which stores them under `config.detection_zones` on its own `cameras` row
and reads them in `pipeline/orchestrator.py`.

**Who reads it.** The AI pipeline only.

**What it is NOT for.** It is **part of a picture, not a place**. A polygon has no name an
operator would recognise as a location, it is meaningless outside the one camera's frame,
and saving one arms nothing.

**The sibling you will confuse it with.** A **no-entry area** is a row in `restricted_zones`,
not a shape in `detection_zones`. The two are drawn on near-identical canvases on different
pages. `detection_zones` is where the pipeline *looks*; `restricted_zones` is what *alarms*.
Anything deciding what a camera's armed zones are has to ask `restricted_zones`
(`getArmedZonesByMonitor`). Neither is a place.

**The known naming gap.** The interface calls it a "detection area" and both services call
it a "zone". That is one thing with two names — a real gap, and its own piece of work. It
is not a second concept, and it is not a reason to add a store.

---

## 6. The face service's `cameras.zone` — dead, and why the column is still there

`ai/face-service/vms_face/domain/models.py` has, on its own `cameras` table:

```python
location: Mapped[str | None] = mapped_column(String(256))
zone:     Mapped[str | None] = mapped_column(String(128))
```

**Both are dead. Nothing writes either one.** The gateway never creates a camera through
the AI service's `POST /cameras` route — it arrives through `_resolve_or_create_camera` in
`api/routes/legacy.py`, which inserts `code`, `name`, `rtsp_url`, `target_fps`,
`detection_input_size`, `enabled` and `config_json`, and **never touches `zone` or
`location`**, on insert or on update. So in every real deployment both columns are NULL on
every row, and always have been.

**They still have readers, and that is the trap.** Do not conclude from a grep that they
are live:

- `journey.py::_event_columns()` SELECTs `Camera.zone` and `Camera.location`.
- `_event_row` returns them, and `_area_label(opening)` reads `zone` then `location` into
  each stop's `zone` field.
- `_stop_note` prints it: "Needs review in {area}".
- The browser's `clusterKeyOf` ([`journey-model.js`](../../frontend/src/modules/person-tracking/journey/journey-model.js))
  clusters stops by `stop.zone` and titles a cluster with it.
- `personnel.py` builds `location or zone or camera_name or "No recent camera"`.

Every one of those readers is reading NULL, forever, and every one of them already has a
correct answer for NULL: `_area_label` returns `None` (it used to return the words "Area
not mapped", which made a missing setting look like a value and collapsed every unmapped
camera into one fake stop), and `clusterKeyOf` then falls back to grouping by camera.

**It is not the place shown on a journey.** Since chapter 30, where a camera is comes from
`camera_place` on the gateway's response. The browser's place resolution reads **only**
`camera_place` (`PLACE_FIELDS = ['camera_place']` in `camera-ref.js`), and a payload
carrying both prefers `camera_place` — there is a test pinning exactly that:
`resolveCamera({ camera_place: 'HQ', zone: 'Floor 2' }).place === 'HQ'`.

**Why the column still exists.** It was created by `0001_initial` and dropping it needs a
migration against a table that every tenant's events foreign-key into, for no behaviour
change — the column is NULL in every row, so it costs nothing but the confusion this
section exists to remove. There is also a second, better reason to leave it: the AI
service's `POST /cameras` route does write it, and that route is a real, tenant-scoped,
documented API for installations that register cameras directly with the AI service rather
than through the VMS. The column is dead *in this product's path*, not malformed.

**If you are about to wire something to it: don't.** Filling `zone` would give you a place
the operator cannot see, cannot edit, and cannot reconcile with the site shown everywhere
else — a second answer to a question that has one. The place the operator edits is in
MySQL, on the site and the recorder, and the gateway already reads it.

---

## 7. What would make this page wrong

This page is correct for a world where **one recorder stands in one place**. Two cases
break it, and `spaces` exists because they are expected:

**The first building with two recorders.** Today a camera's place is its site name, else
its recorder name — and most accounts have no sites, so the recorder name is doing the
work. A building with two recorders means two different place labels for one building,
unless somebody creates the site. The chain already handles this correctly; what changes
is that **creating the site stops being optional**, and the fallback to the recorder name
becomes actively misleading rather than merely coarse. Watch for it the first time an
account has two groups whose `name` describes the same place.

**The first recorder covering several rooms.** A recorder with cameras in reception, the
corridor and the loading bay has one name for three places. The place chain will label all
three "Office 13", and there is no store that can say otherwise — `camera_groups` is a box
with ports, one row per host. **This is the case `spaces` was built to survive**, and it is
the moment to ask whether the place a journey prints should come from the camera's space
membership rather than its recorder. That is a real design question with a real cost (most
cameras belong to no space, so most stops would lose their place), and it is not answered
here. What matters is that it is **this** trigger, not a general tidiness urge, that
reopens the question.

Neither case is a reason to add a store today. Both are reasons to come back to this page.

---

## 8. Before you add a fifth

Ask, in this order:

1. **Is it a place a person can name and point to?** If not, it is a polygon (§5) or a
   measurement unit (§4), and it does not belong in the place chain.
2. **Would the operator edit it?** If yes, it belongs on `sites` or `camera_groups`, where
   they already edit the rest — not on a new table they would have to be taught about.
3. **Would anything store a copy of a name?** If yes, name what invalidates the copy. If
   the answer is "a background job", you are proposing a cache with no owner; the place is
   resolved on read for exactly this reason (§2).
4. **Does a screen already print this?** If two screens print a place, they must resolve it
   the same way. Grep for `camera_place` and for `group.site.name` before adding a third
   resolution.

See also: [`05-data-model.md`](./05-data-model.md) for both databases and their tables,
[`../OCCUPANCY_LOGIC.md`](../OCCUPANCY_LOGIC.md) §3 for why `spaces` is not `camera_groups`,
and [`../RESTRICTED_ZONE_DETECTION.md`](../RESTRICTED_ZONE_DETECTION.md) for the no-entry
polygons.
