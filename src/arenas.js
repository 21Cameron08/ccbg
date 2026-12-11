/**
 * The buildings you can play in: who lives there, what the place is like, and how the
 * game has to light, film and collide with it.
 */
export const ARENAS = [
  {
    id: 'launchpad',
    name: 'Launchpad Arena',
    place: 'Orlando',
    city: 'Orlando, Florida',
    team: 'Orlando Orbiters',
    school: 'Orlando Metropolitan University',
    founded: 1958,
    colors: [['Electric Blue', '#1e63d8'], ['Black', '#0b0c10']],
    conference: 'Sunbelt Atlantic Conference',
    style: 'High-tempo flagship',
    opened: 1972,
    capacity: 5824,
    aka: 'The Pad',
    tag: 'Big, loud, blue steel',
    lore: {
      school: 'Orlando Metropolitan opened in 1958 as a night school for the engineers pouring into Central Florida, and its students voted in the name Orbiters in 1962, the winter an American first circled the Earth. The program has played fast ever since: run after makes, shoot early, wear you out. The high-water mark is the 1996 run to the national semifinals.',
      arena: 'Launchpad Arena opened in 1972 and seats 5,824 under blue steel crescent trusses. Locals call it the Pad. Before every tip the student section counts down from ten, and at zero the building is louder than places twice its size. The Space Race with Space Coast Tech and the Sunshine Showdown with Biscayne fill it every winter.',
    },
    model: 'arena',
    seats: 'seats',
    shots: ['launchpad1', 'launchpad2', 'launchpad3'],
    look: {
      hemi: [0xe6edff, 0x58412c, 1.25],
      key: [0xfff4e2, 2.3, [-5, 26, 7]],
      fills: [[0xdfe8ff, 0.75, [14, 18, -16]], [0xfff0dc, 0.55, [-16, 14, 18]]],
      exposure: 1.0,
      env: 0.55,
      court: [0.3, 1.15],
      seatColors: ['#1b55c0', '#22252c'],
    },
    cam: { h: 8.0, d: 20.5, dz: 0.14, dist: 22, fov: 23, fovMax: 40, lookY: 1.0 },
    hoops: 'floor',
    // things a runner cannot pass through: the stanchion bases
    obstacles: [
      { x0: 15.45, x1: 18.0, z0: -0.72, z1: 0.72 },
      { x0: -18.0, x1: -15.45, z0: -0.72, z1: 0.72 },
    ],
    walls: [
      { axis: 'x', at: 19.5, dir: -1, h: 1.15 },
      { axis: 'x', at: -19.5, dir: 1, h: 1.15 },
      { axis: 'z', at: 10.5, dir: -1, h: 1.15 },
      { axis: 'z', at: -9.0, dir: 1, h: 0.8 },
    ],
    room: { sec: 1.6, wet: 0.22 },
  },
  {
    id: 'halley',
    name: 'Halley Gymnasium',
    place: 'Cape City',
    city: 'Cape City, Massachusetts',
    team: 'Cape City Comets',
    school: 'Cape City College',
    founded: 1910,
    colors: [['Crimson', '#b3202c'], ['Cream', '#efe6d2']],
    conference: 'Northeast independent',
    style: 'Half-court, man-to-man grinders',
    opened: 1931,
    capacity: 1291,
    aka: 'The Icebox',
    tag: 'Old brick, close balcony',
    lore: {
      school: 'Cape City College was founded in 1910, the spring Halley’s Comet hung over the harbor, to train teachers and ship’s officers for a fishing town on the Massachusetts coast. It has about 2,400 students and one thing it does better than anybody its size: guard you. The Comets walk the ball up, play man-to-man, and make a habit of ruining a bigger school’s December.',
      arena: 'Halley Gymnasium went up in 1931, red brick and iron, and nothing important has changed since. It holds 1,291, on wooden bleachers that pull out to the sidelines and in a horseshoe balcony close enough to hear what they think of your jump shot. Students call it the Icebox, because the steam heat never kept up with a January wind off the water. The baskets still hang from the roof trusses.',
    },
    model: 'gym',
    seats: 'gymSeats',
    shots: ['halley1', 'halley2', 'halley3'],
    look: {
      hemi: [0xffe6c4, 0x4a2d1c, 1.0],
      key: [0xffe3b4, 2.0, [-4, 22, 6]],
      fills: [[0xb9c6f2, 0.38, [8, 16, -14]], [0xffd9a6, 0.5, [-12, 16, 12]]],
      exposure: 1.0,
      env: 0.6,
      court: [0.36, 1.0],
      seatColors: ['#9a1c27', '#7c161f'],
    },
    cam: { h: 6.2, d: 15.4, dz: 0.03, dist: 16.6, fov: 30, fovMax: 50, lookY: 1.35 },
    hoops: 'hung',
    // the iron columns under the end balconies
    obstacles: [-1, 1].flatMap((sx) => [-4.2, 4.2].map((z) => ({ x0: sx * 16.56 - 0.07, x1: sx * 16.56 + 0.07, z0: z - 0.07, z1: z + 0.07 }))),
    walls: [
      { axis: 'x', at: 19.1, dir: -1, h: 12 },
      { axis: 'x', at: -19.1, dir: 1, h: 12 },
      { axis: 'z', at: 9.45, dir: -1, h: 0.75 },
      { axis: 'z', at: -8.7, dir: 1, h: 0.8 },
    ],
    room: { sec: 1.0, wet: 0.3 },
  },
];

export const arenaById = (id) => ARENAS.find((a) => a.id === id) || ARENAS[0];
