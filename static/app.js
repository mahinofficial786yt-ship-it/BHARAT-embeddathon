const $ = (id) => document.getElementById(id);
const API_BASE = String(window.BHARAT_API_BASE || "").replace(/\/+$/, "");
const api = async (path, options = {}) => {
  const response = await fetch(`${API_BASE}${path}`, { headers: { "Content-Type": "application/json", ...(options.headers || {}) }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data;
};
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const saved = new Set(JSON.parse(localStorage.getItem("bharat.saved") || "[]"));
const history = JSON.parse(localStorage.getItem("bharat.history") || "[]");
let lastResults = [];
let catalogue = [];
function updateSavedCount(){ $("savedCount").textContent = saved.size; }
function setStatus(message="", error=false){ const el=$("statusMessage"); el.textContent=message; el.classList.toggle("error",error); }
function setService(state,label){ const el=$("servicePill"); el.classList.remove("ok","bad"); if(state)el.classList.add(state); el.querySelector("span").textContent=label; }
async function init(){ updateSavedCount(); try{const h=await api("/api/health"); catalogue=(await api("/api/v1/schemes")).schemes||[]; setService(h.provider_configured?"ok":"",`${h.catalogue_records} schemes available`);
 for(const value of [...new Set(catalogue.map(r=>r.category))].sort()){const o=document.createElement("option");o.value=value;o.textContent=value;$("categoryFilter").append(o);}
 for(const value of [...new Set(catalogue.map(r=>r.state).filter(Boolean))].sort()){if(![...$("stateFilter").options].some(o=>o.value===value)){const o=document.createElement("option");o.value=value;o.textContent=value;$("stateFilter").append(o);}}
 browseCatalogue();}catch(e){setService("bad","Catalogue unavailable");setStatus(e.message,true);} }
function resultCard(r){const isSaved=saved.has(r.id);return `<article class="scheme-card"><div class="scheme-top"><span class="tag">${escapeHtml(r.category)}</span><span class="tag scope">${r.scope==="central"?"Central":"State"}${r.state?` · ${escapeHtml(r.state)}`:""}</span><button class="save-button ${isSaved?"saved":""}" data-save="${escapeHtml(r.id)}" aria-label="${isSaved?"Remove saved scheme":"Save scheme"}">${isSaved?"♥":"♡"}</button></div><h3>${escapeHtml(r.title)}</h3><div class="department">${escapeHtml(r.department||"Department not listed")}</div><p class="scheme-description">${escapeHtml(r.description)}</p><div class="scheme-foot"><span>Verified ${escapeHtml(r.last_verified_at||"date unavailable")} · ${escapeHtml(r.source_org)}</span><a class="source-link" href="${escapeHtml(r.source_url)}" target="_blank" rel="noopener noreferrer">Original source ↗</a><button data-detail="${escapeHtml(r.id)}">View details&nbsp; ↗</button></div></article>`;}
function renderResults(records,title){lastResults=records;$("resultsTitle").textContent=title;$("filters").hidden=!records.length; if(!records.length){$("results").innerHTML=`<div class="empty-state"><div class="welcome-icon" style="margin:auto">⌕</div><h3>No verified records found</h3><p>The current catalogue has no matching records. Try a broader description or check again after the catalogue is updated.</p></div>`;return;}$("results").innerHTML=records.map(resultCard).join("");}
function browseCatalogue(){const state=$("stateFilter").value,category=$("categoryFilter").value,scope=$("scopeFilter").value;const records=catalogue.filter(r=>(!state||r.scope==="central"||r.state===state)&&(!category||r.category===category)&&(!scope||r.scope===scope));renderResults(records,`Browse schemes · ${records.length}`);setStatus(`${catalogue.length} source-linked schemes are available. Open a source link to check current details.`);}
async function runSearch(){const query=$("query").value.trim();if(!query){setStatus("Tell us what kind of support you are looking for.",true);$("query").focus();return;}const b=$("searchButton");b.disabled=true;b.querySelector("span").textContent="Searching…";setStatus("Finding related source-backed records…");$("resultsTitle").textContent="Searching the catalogue";$("results").innerHTML=`<div class="welcome-panel"><div class="welcome-icon">◌</div><div><h3>Comparing meaning across records</h3><p>Your query is sent to the Bharat backend over this website's server connection.</p></div></div>`;$("resultsSection").scrollIntoView({behavior:"smooth",block:"start"});
 try{const data=await api("/api/v1/search",{method:"POST",body:JSON.stringify({query,query_language:$("language").value||null,state:$("stateFilter").value||null,category:$("categoryFilter").value||null,scope:$("scopeFilter").value||null,limit:10})});renderResults(data.results||[],data.results?.length?`Matches for “${query.slice(0,55)}${query.length>55?"…":""}”`:"No matching records");if(data.results?.length){const recent=JSON.parse(localStorage.getItem("bharat.history")||"[]");recent.unshift({query,at:new Date().toISOString()});localStorage.setItem("bharat.history",JSON.stringify(recent.slice(0,20)));setStatus(`${data.results.length} source-backed ${data.results.length===1?"record":"records"} found. Similarity is a retrieval score, not an eligibility decision.`);}else setStatus((data.warnings||[]).join(" ")||"No matching records in the verified catalogue.");}
 catch(e){if(catalogue.length){browseCatalogue();setStatus(`${e.message} Browse the catalogue below while search is unavailable.`,true);}else{renderResults([],"Search unavailable");setStatus(e.message,true);}}finally{b.disabled=false;b.querySelector("span").textContent="Find schemes";}}
function openDetail(id){const r=lastResults.find(x=>x.id===id);if(!r)return;const list=(items)=>items?.length?`<ul>${items.map(i=>`<li>${escapeHtml(i)}</li>`).join("")}</ul>`:`<p>Not available in the source record.</p>`;$("detailContent").innerHTML=`<div class="eyebrow">${escapeHtml(r.category)} · ${r.scope==="central"?"CENTRAL":"STATE"} RECORD</div><h2>${escapeHtml(r.title)}</h2><p>${escapeHtml(r.department||"Department not listed")}${r.state?` · ${escapeHtml(r.state)}`:""}</p><div class="modal-actions"><button data-modal-save="${escapeHtml(r.id)}">${saved.has(r.id)?"♥ Saved":"♡ Save scheme"}</button><button data-share="${escapeHtml(r.id)}">Share</button></div><h3>About this scheme</h3><p>${escapeHtml(r.description)}</p><h3>Benefits</h3>${list(r.benefits)}<h3>Eligibility</h3>${list(r.eligibility)}<h3>Required documents</h3>${list(r.required_documents)}<h3>Application steps</h3>${list(r.application_steps)}<h3>Source & verification</h3><p>${escapeHtml(r.source_org)} · Source language: ${escapeHtml(r.source_language)} · Last verified: ${escapeHtml(r.last_verified_at)}</p><a class="source-link" target="_blank" rel="noopener noreferrer" href="${escapeHtml(r.source_url)}">Open original source ↗</a>${r.official_url?`<br><a class="source-link" target="_blank" rel="noopener noreferrer" href="${escapeHtml(r.official_url)}">Official application ↗</a>`:""}<p>Check current details and eligibility on the official source. A search match does not determine eligibility.</p>`;$("detailDialog").showModal();}
function toggleSaved(id){if(saved.has(id))saved.delete(id);else saved.add(id);localStorage.setItem("bharat.saved",JSON.stringify([...saved]));updateSavedCount();}
async function copyToClipboard(text){
 if(navigator.clipboard?.writeText){
  try{await navigator.clipboard.writeText(text);return;}
  catch(error){if(!(error instanceof DOMException)||!["NotAllowedError","SecurityError"].includes(error.name))throw error;}
 }
 const field=document.createElement("textarea");field.value=text;field.setAttribute("readonly","");field.style.position="fixed";field.style.opacity="0";document.body.appendChild(field);field.select();
 try{if(!document.execCommand("copy"))throw new Error("Clipboard copy was not available.");}finally{field.remove();}
}
function showSimple(title,body){$("simpleContent").innerHTML=`<div class="eyebrow">BHARAT</div><h2>${title}</h2>${body}`;$("simpleDialog").showModal();}
document.addEventListener("click",async e=>{
 const d=e.target.closest("[data-detail]");if(d){openDetail(d.dataset.detail);return;}
 const s=e.target.closest("[data-save]");if(s){toggleSaved(s.dataset.save);renderResults(lastResults,$("resultsTitle").textContent);return;}
 const ms=e.target.closest("[data-modal-save]");if(ms){toggleSaved(ms.dataset.modalSave);openDetail(ms.dataset.modalSave);return;}
 const share=e.target.closest("[data-share]");
 if(share){
  const record=lastResults.find(x=>x.id===share.dataset.share);
  if(!record)return;
  try{
   await copyToClipboard(`${record.title}\n${record.source_url}`);
   share.textContent="Copied!";
   setStatus("Scheme title and source link copied to clipboard.");
  }catch{
   setStatus("Could not copy the link. Allow clipboard access in your browser and try again.",true);
  }
  return;
 }
 if(e.target.matches("[data-close]"))e.target.closest("dialog").close();
});
$("searchButton").addEventListener("click",runSearch);$("query").addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();runSearch();}});
document.querySelectorAll(".suggestions button").forEach(b=>b.addEventListener("click",()=>{$("query").value=b.dataset.query;runSearch();}));
for(const id of ["stateFilter","categoryFilter","scopeFilter"])$(id).addEventListener("change",()=>{if($("query").value.trim())runSearch();else browseCatalogue();});
$("savedNav").addEventListener("click",async()=>{try{const data=await api("/api/v1/schemes/by-ids",{method:"POST",body:JSON.stringify({ids:[...saved]})});lastResults=data.schemes;renderResults(data.schemes,"Your saved schemes");if(!data.schemes.length)$("results").innerHTML=`<div class="empty-state"><h3>No saved schemes yet</h3><p>Save a result to find it here later.</p></div>`;}catch(e){setStatus(e.message,true);}document.querySelector("#resultsSection").scrollIntoView({behavior:"smooth"});});
$("historyButton").addEventListener("click",()=>{const items=JSON.parse(localStorage.getItem("bharat.history")||"[]");showSimple("Search history",items.length?`<div>${items.map(x=>`<p><button class="history-item" data-history="${escapeHtml(x.query)}">${escapeHtml(x.query)}</button><small> · ${new Date(x.at).toLocaleString()}</small></p>`).join("")}</div><button class="primary-action" id="clearHistory">Clear history</button>`:"<p>No searches saved on this device.</p>");});
$("aboutButton").addEventListener("click",()=>showSimple("About this service","<p>Bharat is an independent public-benefit discovery website. It is not a government service. Search finds related records; it does not generate advice or decide eligibility.</p><p>Queries are sent to the Bharat server and the configured BharatGen Param 2 embedding endpoint. Search history and saved IDs stay in this browser.</p>"));
$("adminButton").addEventListener("click",()=>showSimple("Update the verified catalogue",`<p>Upload JSON records whose facts have been checked against their official source. The administrator key is sent to the server for this request only; it is not saved in this browser.</p><form class="admin-form" id="adminForm"><input type="password" id="adminKey" placeholder="Server admin key" required autocomplete="off"><input type="file" id="recordsFile" accept="application/json,.json" required><button class="primary-action">Validate and index records</button><p id="adminStatus" role="status"></p></form>`));
document.addEventListener("click",e=>{if(e.target.id==="clearHistory"){localStorage.removeItem("bharat.history");$("simpleDialog").close();}const h=e.target.closest("[data-history]");if(h){$("query").value=h.dataset.history;$("simpleDialog").close();runSearch();}});
document.addEventListener("submit",async e=>{if(e.target.id!=="adminForm")return;e.preventDefault();const status=$("adminStatus");status.textContent="Reading and indexing records…";try{const records=JSON.parse(await $("recordsFile").files[0].text());const data=await api("/api/v1/admin/schemes",{method:"POST",headers:{Authorization:`Bearer ${$("adminKey").value}`},body:JSON.stringify({records})});status.textContent=`Indexed ${data.imported} records with ${data.model}.`;await init();}catch(err){status.textContent=err.message;}});
$("menuButton").addEventListener("click",()=>showSimple("Explore Bharat","<p><a href='#how'>How it works</a></p><p><a href='#trust'>Trust & sources</a></p><p>Use Saved, Search history, or Catalogue admin at the bottom of the page.</p>"));
init();


// Lightweight pointer parallax and click ripples; both defer to reduced-motion preferences.
const motionOff = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (!motionOff && window.matchMedia("(pointer: fine)").matches) {
  let pointerFrame = 0;
  const heroArt = document.querySelector(".hero-art");
  window.addEventListener("pointermove", (event) => {
    if (pointerFrame) return;
    pointerFrame = requestAnimationFrame(() => {
      const dx = (event.clientX / window.innerWidth - 0.5) * 34;
      const dy = (event.clientY / window.innerHeight - 0.5) * 28;
      document.documentElement.style.setProperty("--pointer-x", `${dx.toFixed(1)}px`);
      document.documentElement.style.setProperty("--pointer-y", `${dy.toFixed(1)}px`);
      pointerFrame = 0;
    });
  }, { passive: true });
  heroArt.addEventListener("pointermove", (event) => {
    const bounds = heroArt.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    heroArt.style.setProperty("--hero-rotate-x", `${(-y * 7).toFixed(2)}deg`);
    heroArt.style.setProperty("--hero-rotate-y", `${(x * 9).toFixed(2)}deg`);
  }, { passive: true });
  heroArt.addEventListener("pointerleave", () => {
    heroArt.style.setProperty("--hero-rotate-x", "0deg");
    heroArt.style.setProperty("--hero-rotate-y", "0deg");
  });
  document.addEventListener("pointermove", (event) => {
    const card = event.target.closest(".scheme-card");
    if (!card) return;
    const bounds = card.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    card.style.setProperty("--card-rotate-x", `${(-y * 5).toFixed(2)}deg`);
    card.style.setProperty("--card-rotate-y", `${(x * 7).toFixed(2)}deg`);
  }, { passive: true });
  document.addEventListener("pointerout", (event) => {
    const card = event.target.closest(".scheme-card");
    if (!card || (event.relatedTarget instanceof Node && card.contains(event.relatedTarget))) return;
    card.style.setProperty("--card-rotate-x", "0deg");
    card.style.setProperty("--card-rotate-y", "0deg");
  });
}
document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || motionOff) return;
  const bounds = button.getBoundingClientRect();
  const diameter = Math.max(bounds.width, bounds.height) * 0.55;
  const ripple = document.createElement("span");
  ripple.className = "button-ripple";
  ripple.setAttribute("aria-hidden", "true");
  ripple.style.width = ripple.style.height = `${diameter}px`;
  ripple.style.left = `${event.clientX - bounds.left - diameter / 2}px`;
  ripple.style.top = `${event.clientY - bounds.top - diameter / 2}px`;
  button.classList.add("ripple-host");
  button.append(ripple);
  window.setTimeout(() => ripple.remove(), 650);
});
