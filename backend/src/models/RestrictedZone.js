const { DataTypes } = require('sequelize');

/**
 * RestrictedZone — a no-entry area drawn on ONE camera. A user can have many
 * zones per camera and across many cameras (that's just multiple rows). The AI
 * intrusion engine reads these per monitorId (see docs/RESTRICTED_ZONE_DETECTION.md).
 */
module.exports = (sequelize) => {
  const RestrictedZone = sequelize.define(
    'RestrictedZone',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      userId: { type: DataTypes.UUID, allowNull: false },
      monitorId: { type: DataTypes.STRING(64), allowNull: false },
      cameraName: { type: DataTypes.STRING(120), allowNull: true },
      name: { type: DataTypes.STRING(120), allowNull: false },
      shape: { type: DataTypes.STRING(16), defaultValue: 'polygon' }, // polygon | rectangle
      points: { type: DataTypes.JSON, allowNull: true },  // [{x,y}, …] normalized 0..100
      rect: { type: DataTypes.JSON, allowNull: true },    // {x,y,w,h} normalized 0..100
      priority: { type: DataTypes.STRING(16), defaultValue: 'high' },
      schedule: { type: DataTypes.STRING(24), defaultValue: 'always' },
      armWindow: { type: DataTypes.JSON, allowNull: true }, // {from,to} for custom schedule (window is reserved)
      dwellSec: { type: DataTypes.INTEGER, defaultValue: 5 },
      // ABSENT MEANS "DOES NOT ALARM", and it used to mean the opposite.
      //
      // This column said `defaultValue: true` while the only client that
      // writes it says false: the zone editor's defaultAccess() is
      // `mode: 'public'`, which restricted-zones-api.js toApi turns into
      // `alertOnEntry: access.mode !== 'public'` -- false. So one field had
      // two defaults pointing opposite ways. A zone created through the API
      // with the flag omitted alarmed; the same zone drawn in the browser did
      // not; and the zone list showed the two identically.
      //
      // No user could reach it, because the save path always sends the flag.
      // A script, a test or a later caller that omitted it got whichever
      // answer its side of the wire believed in, which is the kind of rule
      // that is only discovered by being bitten by it.
      //
      // FALSE is the side that moved, because alarming is a CHOICE an operator
      // makes about a room and not a thing a zone should start doing because
      // nobody said otherwise -- an unasked-for alarm spends a restricted-zone
      // licence and raises events nobody configured. It is also what the
      // editor has always written, so this is the value the table is already
      // full of.
      //
      // `allowNull: false` is the other half. The engine reads
      // `zone.alertOnEntry === false` (zoneIntrusion.service.js), so a NULL
      // row ALARMS -- a third answer to the same question, and the one legacy
      // rows carried. Migration 043 fills those in as `true`, preserving what
      // they do today, and then forbids NULL so the question has one answer.
      //
      // Nothing relies on this default any more either way: the controller
      // states the flag on every write (restrictedZone.controller.js), which
      // is what actually removes the invisible rule. This makes the two sides
      // agree; that makes them not need to.
      alertOnEntry: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      // >0 → capacity/occupancy-threshold mode: alert when this many people are
      // inside (with hysteresis), instead of on any intrusion. NULL = intrusion
      // mode (current behaviour). See docs/DETECTION_DECISION_ALERT_FRAMEWORK.md §8.
      maxOccupancy: { type: DataTypes.INTEGER, allowNull: true },
      allowed: { type: DataTypes.JSON, allowNull: true },   // ['Staff', …] categories that pass through
      enabled: { type: DataTypes.BOOLEAN, defaultValue: true },
    },
    {
      tableName: 'restricted_zones',
      underscored: true,
      indexes: [
        { fields: ['user_id'] },
        { fields: ['user_id', 'monitor_id'] },
      ],
    },
  );

  RestrictedZone.associate = (models) => {
    RestrictedZone.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return RestrictedZone;
};
