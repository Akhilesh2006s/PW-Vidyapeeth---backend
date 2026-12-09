# Phone counselling — optional Exotel click-to-call

The existing recording/upload/text workflow is unchanged. Phone counselling uses the same
AudioFile → session processing → transcription → guideline analysis → registration/stage
pipeline. It does not intercept calls placed outside the application.

## Enable in staging

1. Obtain a company-authorized Exotel India (or Singapore-region) Voice account, active ExoPhone
   and API credentials. Confirm the account's permitted call use, consent process, recording
   access and billing before enabling. All participants must consent before initiating
   recording (including guardians where applicable). The application does not obtain consent
   from the remote participant itself.
2. Set server-side EXOTEL_ACCOUNT_SID, EXOTEL_API_KEY, EXOTEL_API_TOKEN, EXOTEL_CALLER_ID,
   EXOTEL_API_HOST (api.in.exotel.com or api.exotel.com), EXOTEL_RECORDING_HOSTS (exact,
   comma-separated HTTPS recording storage hostnames assigned to your account).
   Do not expose credentials in frontend code. The recording URL must be directly
   downloadable over HTTPS, without forwarding API credentials or following redirects.
3. Use the existing configured transcription and analysis providers (for the Anthropic
   setup, Deepgram and Anthropic keys). MongoDB must be a replica set for registration
   transactions. Use an isolated staging database and persistent recording storage.
4. Run the long-lived Node backend on a single instance with a persistent upload directory;
   its 15-second polling worker receives call details and recordings without requiring a
   browser session or public webhook. Restarting the process resumes pending call checks
   and imported processing. Multi-instance deployments require a shared/durable processing
   queue and shared storage before enabling.
5. Ensure the counsellor's user profile has their correct Indian mobile number.
   In Sessions → New session → Phone Counselling, choose language, contact type, enter
   parent/student number and attest recorded consent. Click Call & Auto Analyse, answer
   the counsellor mobile, then wait for the other participant to connect. Hang up normally.
   The recording is saved and analysis starts automatically; the session displays status.
   Parent-number metadata is used only if the contact type is parent, consent/identity was
   attested, and extracted details are complete and nonconflicting. Student-number calls
   require parent phone evidence from the conversation. No application stage is updated
   automatically. Missing/conflicting details require review.

Calls that fail or are unanswered do not run analysis. Recordings may take time to appear.
An uncertain outbound request is not retried (to avoid duplicate calls/charges); it remains
pending for up to 90 minutes for provider-side reconciliation. Check provider records before
retrying. Individual recordings are capped at 25 MiB, same as manual upload. Phone calling
is disabled when the Exotel configuration is missing. Existing manual recording is unaffected.

## Validation

- npm test: provider request/response simulation, existing voice and guideline regression.
- With a local MongoDB replica set, set TEST_MONGO_URI to a loopback URI and run npm test.
  Integration tests use random isolated databases and mock every outbound provider request.
  They verify recording ingestion, automatic processing, duplicate prevention, stage reuse,
  missed call handling, no repeated dialing and all 15 configured guidelines.
- Before rollout: run a consented call through a company staging Exotel account and actual
  transcription/analysis keys, verify recording URLs and accuracy (Telugu/English/mixed),
  failure cases, storage retention, provider billing and production deployment topology.
  The simulated tests do not certify actual carrier/AI-provider behavior.

Provider docs:
- https://developer.exotel.com/docs/voice-v1/api-reference/connect-two-numbers
- https://developer.exotel.com/docs/voice-v1/api-reference/call-details
