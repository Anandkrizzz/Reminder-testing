# MediMate: push reminders, family missed-dose alerts, calendar alarms (Member 1)

Three layers, so a reminder reaches the user in as many situations as possible:
1. Web Push (server -> phone): reminder arrives even when the website is closed. Needs internet.
2. Family missed-dose alert (server -> caregiver's phone): if no "Taken" within the grace time (30 min), the caregiver is told.
3. Calendar alarms (.ics): the phone's own Calendar rings. Works with NO internet and the app closed.

Run
1. npm install
2. npm start            (http://localhost:3000)
3. npm test             (29 push/family/alert + 10 calendar-file + 19 voice + 10 service-worker + 6 end-to-end push tests)

Test 1: Web Push (laptop)
- Open http://localhost:3000, "Enable push reminders", then "Push in 1 minute", close the tab (keep Chrome running).
- Phone needs https:  cloudflared tunnel --url http://localhost:3000   (open the https link it prints)

Test 2: missed-dose alert (two devices)
- Elderly device: Family setup = Elderly person, family code "family1", Save, Enable push.
- Caregiver device: same family code, Family caregiver, Save, Enable push.
- On the Elderly device press "Add a medicine due in 2 minutes", close the tab, and do NOT tap Taken.
- About 1 minute after the reminder, the caregiver device gets "<name> missed a dose". Both pages show MISSED in the Family record.
- Tapping Taken in time cancels the alert. Snooze restarts the grace time.

Test 3: calendar alarms (works offline)
- Open http://localhost:3000/calendar-test.html, add the 2-minute test dose, tap Download (the server sends the file; a direct link is also shown), open it on the phone
  (Google Calendar / iPhone Calendar), check the event has a reminder, switch on airplane mode and wait.

Test 4: expiry and low-stock alerts, and push time limits
- Press "Add medicines with low stock and expiry dates". Within about 20 seconds you get: Running low (4 tablets, 2 days),
  Expiring soon (Vitamin D, 5 days), Expired (Old cough syrup). Caregivers in the same family get copies ("Amma: Running low: ...").
- Rules: alerts are sent from 09:00 (the profile's own time). Expiry: at 30, 7, 3, 1 and 0 days, then once when expired.
  Low stock: when the stock lasts 3 days or fewer, and "out of stock" at 0; a refill resets it. Each situation is sent once.
- Time limits (TTL): dose and snooze pushes expire after 1 hour, missed-dose alerts after 6 hours, expiry and stock alerts after 12 hours.
  If the phone is offline longer, the push service drops them instead of delivering a stale reminder.
- The app (Member 2) keeps "quantity" up to date (minus 1 on every Taken) and syncs it; the server only reads it.

Test 5: Malayalam voice reminders
- Open /voice-test.html, tap "Enable voice" (browsers only allow speech after one tap), then try the sample buttons.
  The page shows the Malayalam sentence it spoke, so a Malayalam speaker can check the wording.
- If it says "Malayalam voice: not found", install one (Android: Settings > Languages > Text-to-speech > Google TTS > Install voice data > Malayalam).
- Voice with push: on /, press "Enable voice" and "Enable push reminders", keep the page open on screen, press "Add a medicine due in 2 minutes".
  The notification arrives AND the phone speaks it. With the page closed or hidden you only get the notification sound (a browser limit).
- Voice after tapping the notification: tap the notification body (not the Taken / Snooze buttons). MediMate opens a reminder card that
  always shows the notification text and, when the notification has voice data, speaks it in Malayalam (twice). If the browser needs one
  tap before it speaks, the card says so and the big "Tap to hear" button plays it.
- Only dose reminders and expiry / low-stock alerts carry voice data. Test notifications ("Send a push now", "Push in 1 minute") and the
  caregiver's "missed a dose" alert have none, so tapping them shows the text and the note "no spoken message". Test with
  "Add a medicine due in 2 minutes" or "Add medicines with low stock and expiry dates".
- "Preview the reminder card" shows the card (and speaks) without any notification: it tells you whether the page, the voice and the card
  work. If the preview works but tapping a real notification shows nothing, the problem is the notification tap (old service worker or
  server). A red banner at the top of the page shows any page error. The Status box shows the page version (tap-card-3).
- The Status box shows "Service worker version". It must say tap-card-2. If it says "old or not answering", the phone is still running
  an old cached service worker: close ALL tabs of the site, open it again and reload twice (or clear the site data), and restart the
  server with the newest files so new pushes carry the voice data.
- Start delay: the log line after a tap says "on-device voice" or "ONLINE voice, can be slow" and "first word after N ms".
  The first word is slower when the voice is online (it needs the internet first) or when the phone's speech engine has been idle.
  The app now prefers an on-device Malayalam voice automatically, finds voices without waiting for a browser event, and queues the repeat at once.
  On /voice-test.html the voice list shows "on the phone" or "online" for each voice, so you can pick a faster one.
- A listed voice that does not work (no voice data installed, so it stays silent or reports an error) is skipped automatically: after
  3 seconds without a first word the app tries the next voice (other Malayalam voices, then English). The Malayalam voice that worked is
  remembered for next time. Voice picked in /voice-test.html is also remembered and used on the main page. The log and the card show
  which voices were skipped.
- Speed 0.85 and said twice, for elderly users. Sentences: dose (with after-food), meal, exercise, expiry, expired, low stock, out of stock.

Troubleshooting: an alert or push does not arrive
- test/e2e-push.test.js runs a fake push service that checks what the server really sends: the VAPID signature, the headers and the
  encrypted message, which it decrypts with the device's own keys (RFC 8291). Passing means the server's messages are valid Web Push.
- A dose reminder that could not be delivered (push service down, no network on the laptop) is retried after 30 s, 60 s, 90 s and 120 s,
  inside the 10 minute window. Before, it was lost. A 401/403 in the log means the server key changed: open MediMate on that device.
- If the browser replaces a device's push subscription, the service worker registers the new one automatically (pushsubscriptionchange).
- On the page, look at "Family record": each person shows "N device(s)". The caregiver must show 1 or more. 0 means that device is not
  subscribed on this server (it happens after the server data is deleted or you unzip into a new folder): save the family setup and press
  "Enable push reminders" again on that device.
- The page re-registers a device with the server every time it opens (after you have enabled push once), so a server restart or a
  deleted data.json repairs itself: just open the page on the caregiver device. If the server key (vapid.json) changed, the old browser
  subscription is replaced automatically. Do not delete vapid.json unless you must.
- "Server delivery log" (same box) shows, for the last pushes, who the server sent to and whether the push service accepted it,
  or the error it returned. The terminal running npm start prints the same lines ("[push] sent -> Anil: ...").
- If the push service rejects the time-limit headers the server retries with fewer options automatically ("retried with normal urgency").
- Alerts are sent once per situation. Press "Add medicines with low stock and expiry dates" again to repeat the test (it resets them).
- The caregiver's copy is created when the ELDERLY device sends the medicines, so press the stock button on the elderly device.

Files
- public/voice-reminder.js   MediMateVoice.createVoice(): announce({type:'dose', name, dose, afterFood}), enable(), setVoice(), setRate()
- public/voice-test.html     test page for test 5
- push-server.js         server logic: createService() (due doses, snooze, missed-dose alerts, family) + HTTP
- reminder-engine.js     the app's engine (which doses are due)
- public/sw.js           service worker: shows pushes, Taken / Snooze buttons
- public/push-test.html  test page for tests 1 and 2
- public/ics-export.js   buildICS(medicines, {careItems}) -> calendar text; downloadICS()
- public/calendar-test.html  test page for test 3

For Member 3 (PHP): copy createService(); a cron job every minute runs checkDue(). Tables: profiles (name, familyId, role),
push subscriptions per profile (endpoint + keys), pending doses (doseId, deadline), dose logs (status taken/skipped/missed).

Limits (write these in the report)
- Push needs internet. Calendar alarms need the user to import the file, and must be exported again when medicines change.
- Alarms ring from the calendar app, so the user can't tap Taken on them; Taken is recorded in MediMate (or by the caregiver).
- Ongoing medicines are exported for 90 days.
