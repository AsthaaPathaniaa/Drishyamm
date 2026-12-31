'use strict';

/**
 * vehicle_watchlist — the plates an account wants to be told about.
 *
 * A blacklisted PERSON already raised an alert; a blacklisted VEHICLE could
 * not, because no plate was stored anywhere. The watchlist screen read its rows
 * from a fixture file compiled into the browser bundle, so a plate added there
 * vanished on refresh and was never compared against a read.
 *
 * `user_id` is the ACCOUNT OWNER (parent_user_id || id), like reports (033) and
 * cases (041): the night shift must be alerted about the plate the day shift
 * added.
 *
 * `plate` is stored NORMALISED -- uppercase, letters and digits only
 * (src/utils/plateNormalise.js). The unique index can only mean "once per
 * account" if both the typed plate and the camera's read spell it that way.
 *
 * Raw CHAR(36) for the user columns, NOT Sequelize.UUID: users.id is CHAR(36)
 * utf8mb4_unicode_ci and UUID renders as CHAR(36) BINARY, which trips errno 150
 * (the lesson migrations 008 and 039 record). Idempotent, so a re-run on a
 * server that already has the table is a no-op rather than a failure.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((t) => String(t).toLowerCase());
    if (tables.includes('vehicle_watchlist')) return;

    await queryInterface.createTable('vehicle_watchlist', {
      id: { type: 'CHAR(36)', allowNull: false, primaryKey: true },
      user_id: { type: 'CHAR(36)', allowNull: false },
      plate: { type: Sequelize.STRING(16), allowNull: false },
      // blacklist | stolen | vip | police_interest -- the same four values the
      // Joi schema states. ENUM rather than a free string so a level nothing
      // rejects cannot be written by a script or a later caller and then shown
      // to a guard as though somebody had chosen it.
      watch_level: {
        type: Sequelize.ENUM('blacklist', 'stolen', 'vip', 'police_interest'),
        allowNull: false,
        defaultValue: 'blacklist',
      },
      reason: { type: Sequelize.STRING(500), allowNull: false },
      owner_note: { type: Sequelize.STRING(500), allowNull: true },
      added_by: { type: 'CHAR(36)', allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
    });

    // ONE index doing both jobs: it forbids a second row for the same plate on
    // the same account, and it is the index the ingest path seeks on -- asking
    // (this account, this exact plate) once per plate read, rather than reading
    // the account's plates and comparing them in the application.
    await queryInterface.addIndex('vehicle_watchlist', ['user_id', 'plate'], {
      unique: true, name: 'vehicle_watchlist_user_plate',
    });
  },

  async down(queryInterface) {
    const tables = (await queryInterface.showAllTables()).map((t) => String(t).toLowerCase());
    if (!tables.includes('vehicle_watchlist')) return;
    await queryInterface.dropTable('vehicle_watchlist');
    // MySQL keeps no separate ENUM type, so dropping the table is enough; the
    // guard above is what makes a repeated `down` safe.
  },
};
