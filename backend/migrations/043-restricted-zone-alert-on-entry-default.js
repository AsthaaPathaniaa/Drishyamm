'use strict';

/**
 * restricted_zones.alert_on_entry — one default instead of two opposite ones.
 *
 * The column was declared `DEFAULT true` while the only client that writes it
 * means false: the zone editor's `defaultAccess()` is `mode: 'public'`, and
 * restricted-zones-api.js toApi sends `alertOnEntry: access.mode !== 'public'`.
 * So a zone created through the API with the flag omitted alarmed on entry,
 * the same zone drawn in the browser did not, and the zone list showed them
 * identically. No user could reach it — the save path always sends the flag —
 * but a script, a test or a later caller that omitted it got a different
 * answer depending on which side of the wire read it.
 *
 * TWO CHANGES, and the second is the one that matters.
 *
 *   1  the DEFAULT becomes false, matching the editor. This affects rows
 *      inserted in future with no value given, and nothing else.
 *   2  the column becomes NOT NULL. `alert_on_entry` was nullable, and the
 *      engine reads `zone.alertOnEntry === false` (zoneIntrusion.service.js) —
 *      so NULL is a THIRD answer, and it alarms. Forbidding it leaves the
 *      question one answer.
 *
 * EXISTING ROWS ARE NOT RETARGETED. A row with a value keeps it, and a NULL
 * row is filled in as `true` — not false — because `true` is what it does
 * today: the engine alarms on it, and zonePublicCapacity.test.js pins that
 * ("treating a missing field as false would silently mute every zone in an
 * existing deployment"). Backfilling to the new default would disarm live
 * zones on deploy, which is the one outcome this migration must not have.
 * The new default is for rows that do not exist yet.
 *
 * Idempotent, and safe to run on a table that has already been changed: every
 * step is guarded on what `describeTable` reports.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('restricted_zones').catch(() => null);
    if (!table || !table.alert_on_entry) return;

    // FIRST, and separately: MODIFY ... NOT NULL fails outright on a table
    // holding NULLs under MySQL's strict mode, so the backfill cannot be part
    // of the same statement. `true` preserves what these rows do now.
    await queryInterface.sequelize.query(
      'UPDATE restricted_zones SET alert_on_entry = true WHERE alert_on_entry IS NULL',
    );

    await queryInterface.changeColumn('restricted_zones', 'alert_on_entry', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
  },

  async down(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('restricted_zones').catch(() => null);
    if (!table || !table.alert_on_entry) return;
    // Back to the declaration this replaced. The rows are left alone: the
    // backfill above is not undone, because `true` is what those rows meant
    // and re-NULLing them would only restore an ambiguity.
    await queryInterface.changeColumn('restricted_zones', 'alert_on_entry', {
      type: Sequelize.BOOLEAN,
      allowNull: true,
      defaultValue: true,
    });
  },
};
