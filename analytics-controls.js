"use strict";

// Separate operational pauses. Explicit 0/1 overrides the legacy heavy-work
// switch; invalid values fail closed. Restoring saved results is read-only.
function paused(key,fallback,env=process.env){
 const value=String(env[key]??"").trim();
 return value===""?fallback:value!=="0";
}
function legacyPaused(env=process.env){return paused("TOPSENSE_ANALYTICS_PAUSE_HEAVY",true,env)}
function savedTypesPaused(env=process.env){return paused("TOPSENSE_SAVED_TYPES_PAUSED",false,env)}
function researchPaused(env=process.env){return paused("TOPSENSE_RESEARCH_PAUSED",legacyPaused(env),env)}
function classificationPaused(env=process.env){return paused("TOPSENSE_CLASSIFICATION_PAUSED",legacyPaused(env),env)}
function crmChangesPaused(env=process.env){return paused("TOPSENSE_CRM_CHANGES_PAUSED",legacyPaused(env),env)}
function historyPaused(env=process.env){return paused("TOPSENSE_HISTORY_PAUSED",legacyPaused(env),env)}
function snapshot(env=process.env){return {savedTypesPaused:savedTypesPaused(env),
 researchPaused:researchPaused(env),classificationPaused:classificationPaused(env),
 crmChangesPaused:crmChangesPaused(env),historyPaused:historyPaused(env)}}
module.exports={savedTypesPaused,researchPaused,classificationPaused,crmChangesPaused,historyPaused,snapshot};
