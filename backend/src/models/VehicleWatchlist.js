const { DataTypes } = require('sequelize');

/**
 * VehicleWatchlist — the plates an account wants to be told about.
 *
 * Until this table existed a blacklisted PERSON raised an alert and a
 * blacklisted VEHICLE could not: the watchlist screen read its rows from a
 * fixture file in the browser bundle, so a plate "added" there lived until the
 * page was refreshed and was never compared against anything the cameras read.
 *
 * One row is one plate on one account's list. `plate` is stored NORMALISED
 * (utils/plateNormalise.js): uppercase, letters and digits only. That is not a
 * display choice — it is what makes the column comparable. A plate typed as
 * "MH 12 AB 1234" and a read that arrives as "mh12ab1234" are one vehicle, and
 * the unique index below can only enforce "once per account" if both sides
 * spell it the same way.
 *
 * `userId` is the ACCOUNT OWNER (users.parent_user_id || users.id), like
 * reports (033) and cases (041). A watchlist is a thing an organisation keeps,
 * not a thing each operator keeps privately: the guard on the night shift must
 * be alerted about the plate the day shift added. Scoping it to the signed-in
 * user instead would give every sub-user their own invisible list.
 */
module.exports = (sequelize) => {
  const VehicleWatchlist = sequelize.define(
    'VehicleWatchlist',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      // CHAR(36), not Sequelize.UUID: users.id is CHAR(36) utf8mb4_unicode_ci and
      // UUID renders as CHAR(36) BINARY, which trips errno 150 on the index --
      // the same collation trap AIEvent and migration 039 record.
      userId: { type: DataTypes.STRING(36), allowNull: false },
      // 16 is deliberate headroom over an Indian registration (MH12AB1234 is 10)
      // for the state and BH-series formats, and still short enough that the
      // (user_id, plate) index stays narrow.
      plate: { type: DataTypes.STRING(16), allowNull: false },
      // WHY this vehicle is on the list, and the field an operator acts on.
      // Stated as four values here and in the Joi schema rather than as "a
      // string": a level nothing rejects is stored, read back, and shown to a
      // guard as though somebody had chosen it, and it would also reach the
      // alert that tells them how hard to react.
      watchLevel: {
        type: DataTypes.ENUM('blacklist', 'stolen', 'vip', 'police_interest'),
        allowNull: false,
        defaultValue: 'blacklist',
      },
      // Required, and capped. This text is carried on the alert so the person
      // walking to the gate knows what they are walking into; a plate on a
      // watchlist with no reason is a row nobody can act on.
      reason: { type: DataTypes.STRING(500), allowNull: false },
      // Free-text detail that is NOT put on the alert: the registered keeper, a
      // phone number, a case reference. Nullable because most rows will not
      // have one.
      ownerNote: { type: DataTypes.STRING(500), allowNull: true },
      // Who put it there. Nullable only so a row survives the user being
      // deleted; the audit log is the durable record of who added and removed
      // what (utils/audit.js), this column is for showing a name in the table.
      addedBy: { type: DataTypes.STRING(36), allowNull: true },
    },
    {
      tableName: 'vehicle_watchlist',
      underscored: true,
      indexes: [
        // Both jobs in one index. UNIQUE enforces "a plate appears once per
        // account" -- two rows for one vehicle would mint two alerts per read
        // and let an operator remove one and believe the plate was off the
        // list. Leading on user_id makes it the lookup index too: the ingest
        // path asks (this account, this exact plate) and gets a single-row
        // index seek, never a scan of the account's plates.
        { unique: true, fields: ['user_id', 'plate'], name: 'vehicle_watchlist_user_plate' },
      ],
    },
  );

  VehicleWatchlist.associate = (models) => {
    VehicleWatchlist.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return VehicleWatchlist;
};
