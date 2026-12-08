# Reading the World: Design Notes

*Findings from a design conversation on 2026-12-01, after the first 32-hour hardware night and a simulated preview week. These are notes on what the designer wants from the worlds. They hold no tasks and no fixes; open work lives in `tasks.md` (Phase 2, Reading the World).*

## What works

- Carrying a world in a pocket. The islands talk to each other, and an island that comes home syncs with the base. The hardware side does what it was meant to do.
- The map is the part the designer enjoys most: provinces changing hands, realms growing and shrinking.
- The sim already makes falls that feel meaningful: a rising crushed, an underdog winning, a war that drags on too long.

## What falls flat

- **The telling reads as a stream.** In a Gazette the designer reads the era headline, the regional reports and the power rankings, then gets lost in small places and names they can't track without a map. A preview island had 79–95 wars, 10–13 realms and about 160 events a day across 48 generated place names.
- **Sifting is work.** The designer currently asks Claude to summarize a pull, because a summary that compares with before and picks what changed reads better than the Gazette's lists.
- **Nothing has stuck yet.** In Dwarf Fortress and RimWorld a few characters and stories stay with the designer, from living with them over time. No realm, place or ruler from these worlds has yet.

## The scale the designer cares about

- **A long time, open-ended.** "About a month" was given as an example of scale, not a limit: a world may run for months. The point of the project is what happens when a world in a pocket is left to evolve for a long time (the inspiration is the car-battery world from *Rick and Morty*).
- **Irregular visits.** Sometimes daily, sometimes forgotten for weeks and then "I wonder how this is doing". The world always runs in the background. A visit is 5–10 minutes, ideally on a phone, or at the desktop through the base every day or two.
- **Macro over micro, with the micro kept.** After a month the designer would want:
  - a timelapse, or a historical map
  - a chronicle of the major ages and events
  - long-run contrasts: an empire that survived the whole month; a province that never changed hands next to one that had a new ruler every day

  Detail stays available to dig into ("the Great War of day 13"), but is never forced on the reader.

These scales don't line up today. The sim tells its story by the hour. The designer looks once a day or less. What they care about plays out over weeks. The Gazette sits in between: a daily list of hour-sized events. It says too much for a short visit, and never steps back far enough for the long arc.

## What makes a visual work (starting points for any new one)

*From the tree of realms mock-up, 2026-12-07 (`tasks.md` Phase 0, 0.5). The designer: "This is the kind of info my brain loves, and I feel it is well suited to the limitations of this project. We're not following a rags-to-riches citizen becoming a ruler. We're following a kingdom over time." Each point names what showed it. The designer's weighting (same day): relationships first ("the main scoop of ice cream"), shape second ("the sprinkles"); nothing else missing, apart from things that would change the sim.*

1. **Relations, not lists (first).** A name sits in a place (parent, offshoot, heir), and the place makes it stick. The saga's first draft failed here: the same facts again, as prose.
2. **Shape tells the story before words do (second).** A branch swells as a realm rises and thins as it declines; a bud is a break, a ✗ an end. Halirheim's fall is seen before its name is read.
3. **Follow what lasts.** The unit is a realm and its house over days, the grain the sim actually has, not a person who is gone by the next visit (a reign lasts a median 7.6 h; a realm about 115 h).
4. **The whole life at once.** One time axis from the first day to now, so the long arc is a glance. The long run is the draw.
5. **Every mark is something the sim did.** Thickness is provinces, a tick a new ruler, a stem a rebellion or partition. Nothing invented, so "how did the rules make this?" always has an answer.
6. **Small facts as texture, detail on demand.** The ruler ticks give the days a pace without asking to be read; names, epithets and numbers wait for a hover or a click.
7. **One moment for everything.** On the map's clock: after the moment is faded, a click moves the moment, every island on one clock and one scale.
8. **It grows with the world.** Readable at 5 days, richer at 30; an open-ended world makes it better, not busier.
9. **Explain the encoding once.** A key under the chart, not text in the side panel.
10. **Beside the map.** The map says where; the tree says when, and from whom.

What doesn't work, from the same weeks: a daily stream to sift (the Gazette), the same dense facts in another form (the first saga), cards competing for the side panel.

Words and pictures split the work: where a visual already shows *when* and *what*, the words tell *why* and *who*. "Most great texts aren't walls of dates, they're stories."

## Three relationships with a world

| As | What holds them | The question they bring |
|---|---|---|
| **Carrier** | A physical world in a pocket that the outside world influences. The most intriguing part of the project. | What did my life do to it? |
| **Experimenter** | Leaving a set of rules alone to see what they produce, and caring how the code plays out as much as about any kingdom. | How did this all fare? What did the rules cause? |
| **Fan** | A realm the designer picks, followed through its rise, its fall and whatever came after it. | How is my realm doing, and who carries on its line? |

These are moods of one reader, not separate users. Which one applies depends on whether the designer has found a team to root for. If so, they follow its rise, fall and lineage. If not, they look at the whole world.

- **Choosing a realm.** What draws the designer to a realm is all of the above: underdog, size, name, colour, place on the map. They pick it themselves in the UI, then follow it through the timelapse and everything else.
- **When it falls.** They usually follow what came after it (a rebel offshoot, the land, the bloodline). The thread has to survive deaths, risings and a three-week absence.

## Boundaries

- **Watch only.** The ethos is "what happens if I leave this set of rules alone?" The designer never steers the world. Outside influence comes from the physical world the board lives in (radio weather today, `architecture.md`), never from the designer's hand.
- **No financial data.** Another project of the designer's uses real-world financial inputs; this one shouldn't.

## Observations so far

These came up in the conversation. None of them has been decided.

- **The gap is in how stories reach the reader.** The sim may already be mostly right. Changing the sim (for example, fewer realms) should come after the telling is fixed, not before.
- **The carrier relationship is currently invisible.** Where the board is carried really does change its world through radio weather, but nothing ever shows the designer that link.
- **The experimenter's view is a legitimate way to read a world.** Comparing worlds across rule versions (did walls capped at 120 make empires live longer?) is more than a testing chore. A world's history could carry which rules it lived under.
- **Much of it exists already, but not in one place.** The map, the timelapse, realm biographies, family trees and "follow a realm" are all in the dashboard, but none of them is the main way in, and none of them works at a month's scale.

## Open questions

- What does the first screen of a visit look like after one day, and after three weeks?
- How short can the daily telling get before the designer stops caring? Three lines? One?
- Which long-run records matter most: the oldest realm, the most and least contested province, the longest war, the greatest fall?
- How do these reach a phone: the base over home Wi-Fi (`tasks.md` 3.10), a pull to the PC, or an SD card?
- How should the carrier's link show up: the airwaves, where the board went, the gaps when it was off?
