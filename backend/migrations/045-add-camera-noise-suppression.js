'use strict';

/**
 * cameras.noise_suppression: how strongly fan / air / hiss noise is filtered out
 * of a camera's sound, both while listening and in newly stored recordings.
 *
 * Values: 'off', 'light', 'strong'. NULL = never set = off, so nothing changes
 * for existing cameras until someone switches it on.
 *
 * A column, not a key in cameras.settings: several screens rewrite that whole
 * JSON (read, change, write back) and could overwrite this value.
 *
 * Idempotent: adds the column only if absent.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('cameras').catch(() => null);
    if (!table || table.noise_suppression) return;
    await queryInterface.addColumn('cameras', 'noise_suppression', {
      type: Sequelize.ENUM('off', 'light', 'strong'),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('cameras', 'noise_suppression').catch(() => {});
  },
};
