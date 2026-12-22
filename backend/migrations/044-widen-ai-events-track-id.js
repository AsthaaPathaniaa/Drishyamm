'use strict';

/**
 * ai_events.track_id: INTEGER → VARCHAR(64).
 *
 * AI tracker ids are strings ("t00000047"). The model (models/AIEvent.js) was
 * changed to STRING(64) long ago, but no migration followed, so every database
 * built from migrations (008 created the column as INTEGER) still rejects each
 * AI event that carries a track id: "Incorrect integer value: 't00000001' for
 * column 'track_id'", a 500 to the AI's alert-forwarder, and the alert is lost.
 * Seen on the testing server on 2026-12-22.
 *
 * Widening keeps every existing value (integers become their decimal text).
 * Idempotent: does nothing when the column is already a string.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('ai_events').catch(() => null);
    if (!table || !table.track_id) return;
    if (/char|text/i.test(table.track_id.type || '')) return;
    await queryInterface.changeColumn('ai_events', 'track_id', { type: Sequelize.STRING(64), allowNull: true });
  },

  async down(queryInterface, Sequelize) {
    // Only safe while every value is numeric; string ids would be lost, so refuse.
    const [rows] = await queryInterface.sequelize.query(
      "SELECT COUNT(*) AS n FROM ai_events WHERE track_id IS NOT NULL AND track_id NOT REGEXP '^[0-9]+$'",
    );
    if (Number(rows[0].n) > 0) {
      throw new Error(`ai_events has ${rows[0].n} non-numeric track ids; narrowing to INTEGER would lose them`);
    }
    await queryInterface.changeColumn('ai_events', 'track_id', { type: Sequelize.INTEGER, allowNull: true });
  },
};
