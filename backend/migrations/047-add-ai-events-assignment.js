'use strict';

// An alert could be marked SEEN and, for restricted-zone breaches only, marked
// FINISHED (migration 039). Nothing could say whose job it was in between. So
// on a busy shift the same rows are re-read by everyone, two guards walk to
// the same gate, and an alert that looks handled is owned by nobody.
//
// Two columns, the same pair as the acknowledgement and the resolution beside
// them: WHO it was given to and WHEN. Giving an alert to somebody is NOT the
// same claim as having looked at it, so `assigned_at` is set on its own and
// never writes `acknowledged_at` — the API keeps them apart deliberately.
//
// Nothing is backfilled. Every existing row is unassigned, which is true: no
// one has been given any of them.
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('ai_events');
    if (!table.assigned_to) {
      await queryInterface.addColumn('ai_events', 'assigned_to', {
        // CHAR(36) to match users.id, which is CHAR(36) utf8mb4_unicode_ci.
        // Sequelize.UUID renders as CHAR(36) BINARY and trips errno 150 — the
        // same collation trap AIEvent's own comment and migration 039 record.
        type: Sequelize.STRING(36),
        allowNull: true,
      });
    }
    if (!table.assigned_at) {
      await queryInterface.addColumn('ai_events', 'assigned_at', {
        type: Sequelize.DATE,
        allowNull: true,
      });
    }
    // The Alerts page's "Mine" filter: one account's rows assigned to one
    // person. Same access pattern as the acknowledgement index (022) and the
    // resolution index (039), so it is built the same way.
    const [rows] = await queryInterface.sequelize.query(
      'SHOW INDEX FROM ai_events WHERE Key_name = ?', { replacements: ['ix_ai_events_user_assigned'] });
    if (!rows.length) {
      await queryInterface.sequelize.query(
        'ALTER TABLE ai_events ADD INDEX ix_ai_events_user_assigned (user_id, assigned_to), ALGORITHM=INPLACE, LOCK=NONE');
    }
  },

  async down(queryInterface) {
    const [rows] = await queryInterface.sequelize.query(
      'SHOW INDEX FROM ai_events WHERE Key_name = ?', { replacements: ['ix_ai_events_user_assigned'] });
    if (rows.length) await queryInterface.removeIndex('ai_events', 'ix_ai_events_user_assigned');
    const table = await queryInterface.describeTable('ai_events');
    if (table.assigned_to) await queryInterface.removeColumn('ai_events', 'assigned_to');
    if (table.assigned_at) await queryInterface.removeColumn('ai_events', 'assigned_at');
  },
};
