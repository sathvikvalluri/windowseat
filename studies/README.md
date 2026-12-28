# Checking the app on real flights

The engine has been checked against recorded flight paths and against photos other people took. Neither shows whether the side
it picks is the side passengers enjoy more. Only people on real flights can tell us that.

## What to write down

Copy `template.csv` and add one line for each landmark you are sure you saw.

| Column | Example | Meaning |
| --- | --- | --- |
| from, to | SEA, PDX | Airport codes |
| date, time | 2026-06-20, 11:00 | Take-off, local to the departure airport |
| side | left | Your side, facing forward |
| landmark | Mount Rainier | The name the app uses |
| minutes | 11 | Minutes after take-off, or leave it empty |

A phone in airplane mode still records the position of a photo, so the time and place can be read off afterward.

Then run `npx tsx scripts/photo-study.ts log studies/your-file.csv`.

## How many are needed

Aim for at least 30 flights on different routes, from several people, on both sides of the aircraft. Write down flights where the
app was wrong as carefully as flights where it was right. With 30 flights, a result of 80% could really be anywhere from about
63% to 90%.

## Usability sessions

Five people who have not seen the app are enough to find the main problems. Ask each one to do these without help, on their own
phone, and note where they stop or guess:

1. Find out where to sit on a flight they have booked.
2. Say why the app chose that side, in their own words.
3. Find when the best sight passes.
4. Say how sure the app is, and what it leaves out.
5. Save the flight, turn on airplane mode and open it again.
