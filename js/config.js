// Knowledge (KMS v2) settings. All public: the Worker address, and the Planner's Supabase project
// with its publishable key, which the Planner app already ships in its own public bundle.
// No secrets here, ever. The sign-in is the Planner's; the data lives in Knowledge's own database
// (Cloudflare D1, reached only through the Worker).

export const API_BASE = 'https://lively-cloud-d5df.yapharden13.workers.dev'
export const PLANNER_URL = 'https://rleqtargnhpsojfpegtf.supabase.co'
export const PLANNER_KEY = 'sb_publishable_hXTenPfb-Bdy1sH3P3amWw_WwuWnPoc'
// The Planner logs in by username; Supabase Auth sees a never-shown shadow address (Planner sync/supabase.ts).
export const PLANNER_EMAIL_DOMAIN = '@planner-account.com'

// Storage on this device. Knowledge clears or rewrites only its own names (kms2:*, IndexedDB kms-v2),
// never the Planner's shared sign-in key (sb-rleqtargnhpsojfpegtf-auth-token).
export const IDB_NAME = 'kms-v2'
export const PLANS_IDB = 'kms-v2-plans' // the plans and the last Planner read-back (its own database, so kms-v2 needs no upgrade)
export const LS = {
  signedOut: 'kms2:signed-out', // "1" after Sign out of Knowledge: ignore the Planner session here until the next sign-in
  device: 'kms2:device', // random id of this browser, for cfg:import.<device>
  v1Local: 'kms2:v1-local', // the old progress was copied into this device's store (once)
  catalog: 'kms2:catalog', // the last live catalog answer { etag, body }
}
export const OLD_CLOUD_CFG = 'kms-cloud-cfg' // the old email-only sync setting: removed on the first load

// The Planner's linking contract v2 (Planning System/docs/linking-contract.md, live since Planner 35a051e,
// 2026-12-23): Knowledge may set a time block, change its own tasks after a tap and read its deleted ones.
export const CONTRACT_V2 = true
