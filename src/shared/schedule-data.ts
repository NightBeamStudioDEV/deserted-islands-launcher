// Bundled copy of design/STRUCTURES_SPEC.json -> schedule.days[] and design/LAUNCHER_ART_DIRECTION.md 6.2.
// Only titles and start times are ever shown for future days (see season-view.ts).
export interface DayMeta {
  day: number;
  title: string;
  subtitle: string;
  localStart: string; // Africa/Tunis wall clock
  offsetMinutes: number; // from season start (Day 1 00:00 local) to the main event start
  durationMinutes: number;
  description: string;
  caption: string;
}

export const SEASON_TIMEZONE = "Africa/Tunis";

export const DAYS: readonly DayMeta[] = [
  { day: 1, title: "The Shipwreck", subtitle: "The chart showed nothing here but depth.", localStart: "18:00", offsetMinutes: 1080, durationMinutes: 180, description: "The server opens at 18:00. You will wake up on a beach with whatever the wreck left you. Find water. Then look up.", caption: "until tonight's event" },
  { day: 2, title: "The Lost Treasure", subtitle: "Four quarters of one account.", localStart: "20:00", offsetMinutes: 2640, durationMinutes: 100, description: "At 20:00 something opens in each island's old village. Tonight is also the first night players can hurt each other.", caption: "until tonight's event" },
  { day: 3, title: "The Merchant's Arrival", subtitle: "Weighed, not haggled.", localStart: "20:00", offsetMinutes: 4080, durationMinutes: 150, description: "Sails are sighted at 19:30. The market opens at 20:00 at Tollring, in the north. Bring what your island has too much of.", caption: "until sails are sighted" },
  { day: 4, title: "The Island Games", subtitle: "Loser pays. Winner carries.", localStart: "18:00", offsetMinutes: 5400, durationMinutes: 255, description: "From 18:00 on Assize Isle, in the east: boats, bows, climbing, duels, and one thing all four islands have to do together.", caption: "until tonight's event" },
  { day: 5, title: "The Blood Moon", subtitle: "Nobody sleeps under this moon.", localStart: "21:00", offsetMinutes: 7020, durationMinutes: 90, description: "From 21:00 the night will last longer than it should. Keep your island's fire lit. Do not plan on sleeping.", caption: "until moonrise" },
  { day: 6, title: "The Forbidden Island", subtitle: "Come to pay or do not come.", localStart: "20:00", offsetMinutes: 8400, durationMinutes: 150, description: "At 20:00 the water around the middle island changes. Four people are needed at four places at once.", caption: "until tonight's event" },
  { day: 7, title: "The Last Horizon", subtitle: "Everything here was borrowed.", localStart: "20:00", offsetMinutes: 9840, durationMinutes: 120, description: "20:00. Be online. Be early. Everything you have built is below a line you have been walking past all week.", caption: "until dusk" },
];
