/**
 * What the player is wearing. The model carries every sleeve, the tights, a headband and three
 * pairs of shoes as separate skinned meshes; a look just shows some of them and tints them.
 */
const SIDES = { off: 'Off', right: 'Right', left: 'Left', both: 'Both' };
const COLORS = { white: 'White', black: 'Black', blue: 'Blue' };
const HEX = { white: '#f1f2f4', black: '#17181d', blue: '#1257c9' };

/** Menu rows, in order: option key -> { value: label }. */
export const LOOK_OPTIONS = {
  sleeve: SIDES,
  sleeveColor: COLORS,
  legSleeve: SIDES,
  legSleeveColor: COLORS,
  tights: { off: 'Off', three: 'Three-quarter', full: 'Full length' },
  tightsColor: COLORS,
  shoes: { Low: 'Low top', Mid: 'Mid top', High: 'High top' },
  shoeColor: COLORS,
  headband: { off: 'Off', ...COLORS },
};
export const DEFAULT_LOOK = {
  sleeve: 'off', sleeveColor: 'white', legSleeve: 'off', legSleeveColor: 'white',
  tights: 'off', tightsColor: 'black', shoes: 'Mid', shoeColor: 'white', headband: 'off',
};
/** A color row means nothing while its piece is off: option key -> is it in play? */
export const LOOK_LIVE = {
  sleeveColor: (l) => l.sleeve !== 'off',
  legSleeveColor: (l) => l.legSleeve !== 'off',
  tightsColor: (l) => l.tights !== 'off',
};

// upper, trim, sole
const SHOE_WAYS = {
  white: ['#f1f2f4', '#1257c9', '#0d0e12'],
  black: ['#17181d', '#1257c9', '#e9eaee'],
  blue: ['#1257c9', '#f1f2f4', '#e9eaee'],
};

/** Dress a player model the way `look` says. */
export function applyLook(model, look) {
  const on = (side, which) => which === 'both' || which === side;
  const show = {
    Gear_ArmSleeve_L: on('left', look.sleeve),
    Gear_ArmSleeve_R: on('right', look.sleeve),
    Gear_LegSleeve_L: on('left', look.legSleeve),
    Gear_LegSleeve_R: on('right', look.legSleeve),
    Gear_TightsUpper: look.tights !== 'off',
    Gear_TightsLower: look.tights === 'full',
    Gear_Headband: look.headband !== 'off',
    Shoes_Low: look.shoes === 'Low',
    Shoes_Mid: look.shoes === 'Mid',
    Shoes_High: look.shoes === 'High',
  };
  const way = SHOE_WAYS[look.shoeColor] || SHOE_WAYS.white;
  const tint = {
    GearArm: HEX[look.sleeveColor],
    GearLegSleeve: HEX[look.legSleeveColor],
    GearTights: HEX[look.tightsColor],
    GearHeadband: HEX[look.headband] || HEX.white,
    Shoe: way[0], ShoeTrim: way[1], ShoeSole: way[2],
  };
  // cloth lies a hair off the skin: pull it toward the camera so the two never flicker at a distance
  const lift = { GearTights: -1, GearArm: -2, GearHeadband: -2, GearLegSleeve: -3 };
  model.traverse((o) => {
    if (o.name in show) o.visible = show[o.name];
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (m.name in tint) m.color.set(tint[m.name]);
      if (m.name in lift && !m.polygonOffset) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = lift[m.name];
        m.polygonOffsetUnits = lift[m.name];
      }
    }
  });
}
