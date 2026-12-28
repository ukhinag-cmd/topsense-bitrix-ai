# topsense-bitrix-ai

## Independent analytics pauses

`0` permits a job; `1` pauses it. Invalid nonempty values pause the job.

| Variable | Job | Default |
| --- | --- | --- |
| `TOPSENSE_SAVED_TYPES_PAUSED` | Restore saved AI, legacy registry, type ledger and cached site evidence | `0` |
| `TOPSENSE_CLASSIFICATION_PAUSED` | Bounded paid classification batches | Legacy heavy pause |
| `TOPSENSE_RESEARCH_PAUSED` | Website/name/mail research | Legacy heavy pause |
| `TOPSENSE_CRM_CHANGES_PAUSED` | Daily new-deal/correspondence delta | Legacy heavy pause |
| `TOPSENSE_HISTORY_PAUSED` | Full historical deal/lead audit | Legacy heavy pause |

The legacy `TOPSENSE_ANALYTICS_PAUSE_HEAVY` defaults to `1` and supplies
defaults only for jobs without an explicit override. It never blocks saved
type restoration. Restoring evidence does not start website crawling.

Classification still requires `TOPSENSE_ANALYTICS_READONLY=1` and
`TOPSENSE_PAID_CLASSIFICATION_ENABLED=1`, a successfully restored checkpoint,
and the existing cumulative `TOPSENSE_PAID_CLASSIFICATION_BUDGET_USD` limit.
No budget increase or retry of previously paid reservations is implied.
`TOPSENSE_CLASSIFICATION_BATCH_SIZE` defaults to 10 (maximum 150), and
`TOPSENSE_CLASSIFICATION_WORKERS` defaults to 1 (maximum 4). Batches normally
wait 12 minutes between runs; a drained queue waits 12 hours. The dashboard
reloads saved results after each batch without requiring an active browser.

To resume classification while keeping costly historical research paused:
set saved-types pause to `0`, classification pause to `0`, research and
history pauses to `1`. Configure the daily CRM delta independently.
Keep the existing budget and legacy CRM automation settings unchanged.

The protected dashboard reports pause states, checkpoint errors, batch
status, remaining candidates and timestamps in Moscow time. Aggregate
`live-classification-counter` logs also run while research is paused.
