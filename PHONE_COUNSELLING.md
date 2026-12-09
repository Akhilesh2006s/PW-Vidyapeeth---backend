# Direct SIM call and recording upload

No cloud telephony account, API key or phone subscription is needed by the application.
The device makes its own calls; usual mobile plan charges may apply.

1. Sign in as a counsellor and open Sessions → New session → Phone Counselling.
2. Choose parent/student, enter a valid Indian mobile number and select spoken language.
   Prepare phone call creates an unregistered counselling session, not a student/parent
   profile. The session saves the number for later use.
3. From the saved session, tap Call Now on a mobile device. This opens the device's
   dialer using a tel: link; the counsellor initiates the call. On a computer without
   a calling app, dial the displayed number on your mobile manually.
4. Obtain everyone's permission (including guardians where applicable) before recording;
   record using the phone's own supported call recording feature. Device, region and
   carrier restrictions can prevent recording/exporting. The browser does not capture
   SIM audio or automatically detect call connection/end.
5. Return to the same session. Confirm that the recording corresponds to the selected
   person/number and that everyone agreed to recording and AI processing. Select the
   saved audio file (up to 25 MiB) and choose Upload & Auto Analyse.
6. The upload endpoint automatically queues the existing AI pipeline, which transcribes and analyses the recording and creates or reuses
   student/parent records when the extracted details are complete and consistent.
   A counsellor-confirmed parent number can supply missing phone evidence; a student
   contact number is never substituted for a parent number. Conflicting or incomplete
   information requires review. Existing admission stage and 15-guideline logic are
   preserved.

The direct-call session requires upload consent server-side, not just in the UI.
If no recording is available, the session remains unprocessed. The ordinary voice and
manual/text workflows remain available separately. Automatic recording ingestion can
be added when the organisation identifies the CRM recording API or webhook.

The existing AI provider still needs its real credentials for actual transcription and
analysis (without keys, placeholder mode remains). MongoDB replica-set transactions
are required for registration. No actual calls are made by the backend.

## Validate

- npm test checks validation and existing analysis/registration regression.
- Set TEST_MONGO_URI to a local MongoDB replica-set URI to run isolated real-database
  integration tests. The direct-call test uses authenticated HTTP, actual multipart
  upload and mock external AI responses; no actual call or paid provider request occurs.
- Manually verify the device's dialer and recording/export feature with consent before
  production use. Do not claim automatic SIM recording.
