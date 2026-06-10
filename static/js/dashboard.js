/* ════════════════════════════════════════════════
   TRAFFICAI — DASHBOARD JS (Fixed)
   ════════════════════════════════════════════════ */

// ─── State ───────────────────────────────────────
let videoPath        = 'uploads/traffic.mp4';
let analysisRunning  = false;
let sessionStart     = null;
let peakDensity      = 0;
let totalDensity     = 0;
let densitySamples   = 0;
let pollInterval     = null;

// FIX 1: Frontend hold timers so banners don't flash
let accidentHoldUntil   = 0;  // timestamp ms
let emergencyHoldUntil  = 0;  // timestamp ms
const ACCIDENT_HOLD_MS  = 5000;  // 5 seconds
const EMERGENCY_HOLD_MS = 6000;  // 6 seconds

// ─── Clock ───────────────────────────────────────
function updateClock() {
  document.getElementById('clockDisplay').textContent =
    new Date().toTimeString().slice(0, 8);
}
setInterval(updateClock, 1000);
updateClock();

// ─── Upload ──────────────────────────────────────
const uploadZone    = document.getElementById('uploadZone');
const videoFileInput= document.getElementById('videoFile');

uploadZone.addEventListener('dragover', e => {
  e.preventDefault(); uploadZone.classList.add('drag-over');
});
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'));
uploadZone.addEventListener('drop', e => {
  e.preventDefault(); uploadZone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file && file.type.startsWith('video/')) uploadVideo(file);
});
videoFileInput.addEventListener('change', e => {
  if (e.target.files[0]) uploadVideo(e.target.files[0]);
});

function uploadVideo(file) {
  const formData = new FormData();
  formData.append('video', file);
  const prog  = document.getElementById('uploadProgress');
  const fill  = document.getElementById('progFill');
  const txt   = document.getElementById('progText');
  const inner = uploadZone.querySelector('.upload-inner');
  inner.style.display = 'none';
  prog.style.display  = 'block';

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/upload');
  xhr.upload.onprogress = e => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded/e.total)*100);
      fill.style.width = pct+'%';
      txt.textContent  = `Uploading… ${pct}%`;
    }
  };
  xhr.onload = () => {
    prog.style.display  = 'none';
    inner.style.display = 'flex';
    if (xhr.status === 200) {
      const res = JSON.parse(xhr.responseText);
      videoPath = res.path;
      document.getElementById('fileInfo').textContent =
        `✓ ${file.name} (${(file.size/1024/1024).toFixed(1)} MB) • ${res.duration}s`;
      showToast('Video ready for analysis', 'success');
    } else {
      showToast('Upload failed', 'error');
    }
  };
  xhr.onerror = () => {
    prog.style.display  = 'none';
    inner.style.display = 'flex';
    showToast('Upload error', 'error');
  };
  xhr.send(formData);
}

// ─── Analysis Control ────────────────────────────
function startAnalysis() {
  fetch('/start', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({video_path: videoPath})
  })
  .then(r => r.json())
  .then(data => {
    if (data.error) { showToast(data.error, 'error'); return; }
    analysisRunning = true;
    sessionStart    = Date.now();
    peakDensity = totalDensity = densitySamples = 0;
    accidentHoldUntil  = 0;
    emergencyHoldUntil = 0;

    document.getElementById('btnStart').disabled = true;
    document.getElementById('btnPause').disabled = false;
    document.getElementById('btnStop').disabled  = false;
    setLiveStatus(true);
    document.getElementById('modelBadge').textContent =
      data.mode === 'YOLO' ? 'YOLOv8 ACTIVE' : 'DEMO MODE';

    const feed        = document.getElementById('videoFeed');
    const placeholder = document.getElementById('videoPlaceholder');
    feed.src          = '/video_feed?' + Date.now();
    feed.style.display= 'block';
    placeholder.style.display = 'none';

    pollInterval = setInterval(pollData, 800);
    showToast(`Analysis started — ${data.mode} mode`, 'success');
  })
  .catch(() => showToast('Connection error', 'error'));
}

function stopAnalysis() {
  fetch('/stop', {method:'POST'}).then(() => {
    analysisRunning = false;
    clearInterval(pollInterval);
    document.getElementById('btnStart').disabled = false;
    document.getElementById('btnPause').disabled = true;
    document.getElementById('btnStop').disabled  = true;
    setLiveStatus(false);
    document.getElementById('videoFeed').style.display    = 'none';
    document.getElementById('videoPlaceholder').style.display = 'flex';
    hideAccidentBanner();
    hideEmergencyBanner();
    showToast('Analysis stopped', 'info');
  });
}

function togglePause() {
  fetch('/pause', {method:'POST'})
  .then(r => r.json())
  .then(data => {
    const btn = document.getElementById('btnPause');
    if (data.paused) {
      btn.innerHTML = '<span class="btn-icon">▶</span> RESUME';
      setLiveStatus(false, 'PAUSED');
    } else {
      btn.innerHTML = '<span class="btn-icon">⏸</span> PAUSE';
      setLiveStatus(true);
    }
  });
}

// ─── Live Poll ───────────────────────────────────
function pollData() {
  fetch('/data').then(r => r.json()).then(updateDashboard).catch(() => {});
  fetch('/status').then(r => r.json()).then(s => {
    const pct = s.progress || 0;
    document.getElementById('mainProgFill').style.width = pct + '%';
    document.getElementById('progressPct').textContent  = pct + '%';
    document.getElementById('frameInfo').textContent    =
      `Frame: ${s.frame.toLocaleString()} / ${s.total.toLocaleString()}`;
    document.getElementById('fpsbadge').textContent = Math.round(s.fps||0) + ' FPS';
  }).catch(() => {});
}

// ─── Accident Banner ─────────────────────────────
function showAccidentBanner(confidence) {
  accidentHoldUntil = Date.now() + ACCIDENT_HOLD_MS;
  let banner = document.getElementById('accidentBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'accidentBanner';
    banner.style.cssText = `
      position:fixed; bottom:40px; left:50%; transform:translateX(-50%);
      z-index:9999; background:#1a0000;
      border:2px solid #ff2d55; border-radius:8px;
      padding:14px 28px; text-align:center;
      font-family:'JetBrains Mono',monospace;
      font-size:15px; font-weight:700; letter-spacing:2px;
      color:#ff2d55; box-shadow:0 0 30px rgba(255,45,85,0.5);
      animation:fadeIn 0.3s ease;
    `;
    document.body.appendChild(banner);
  }
  banner.innerHTML = `⚠ ACCIDENT DETECTED &nbsp;|&nbsp; Confidence: ${Math.round(confidence*100)}%`;
  banner.style.display = 'block';
}

function hideAccidentBanner() {
  const banner = document.getElementById('accidentBanner');
  if (banner) banner.style.display = 'none';
}

function showEmergencyBanner() {
  emergencyHoldUntil = Date.now() + EMERGENCY_HOLD_MS;
  document.getElementById('emergencyBanner').classList.add('active');
}

function hideEmergencyBanner() {
  document.getElementById('emergencyBanner').classList.remove('active');
}

// ─── Dashboard Update ────────────────────────────
function updateDashboard(data) {
  const now = Date.now();

  // Counts
  animateNumber('totalVehicles', data.total_vehicles);
  animateNumber('countCars',   data.cars);
  animateNumber('countBikes',  data.bikes);
  animateNumber('countBuses',  data.buses);
  animateNumber('countTrucks', data.trucks);

  // Vehicle bars
  const total = Math.max(data.total_vehicles, 1);
  document.getElementById('barCars').style.width   = ((data.cars/total)*100)+'%';
  document.getElementById('barBikes').style.width  = ((data.bikes/total)*100)+'%';
  document.getElementById('barBuses').style.width  = ((data.buses/total)*100)+'%';
  document.getElementById('barTrucks').style.width = ((data.trucks/total)*100)+'%';

  // Density gauge
  const score = data.density_score || 0;
  updateGauge(score, data.density);

  // Signal
  updateSignal(data.signal_recommendation, data.signal_time, data.total_vehicles);

  // FIX 1: Accident banner — only set hold timer when newly detected
  // hold timer managed on frontend, doesn't flash every 800ms poll
  if (data.accident_detected) {
    showAccidentBanner(data.accident_confidence || 0);
  } else if (now > accidentHoldUntil) {
    hideAccidentBanner();
  }

  // FIX 1: Emergency banner — same hold logic
  if (data.emergency_detected) {
    showEmergencyBanner();
  } else if (now > emergencyHoldUntil) {
    hideEmergencyBanner();
  }

  // Accident risk meter
  updateRisk(data.accident_risk);

  // Analytics
  document.getElementById('statFrames').textContent =
    (data.frames_analyzed||0).toLocaleString();
  if (sessionStart) {
    document.getElementById('statSession').textContent =
      Math.floor((Date.now()-sessionStart)/1000) + 's';
  }
  if (score > peakDensity) {
    peakDensity = score;
    document.getElementById('statPeak').textContent = peakDensity + '%';
  }
  totalDensity += score; densitySamples++;
  document.getElementById('statAvg').textContent =
    Math.round(totalDensity/densitySamples) + '%';

  // Footer
  if (data.last_updated) {
    document.getElementById('lastUpdated').textContent =
      'Updated: ' + new Date(data.last_updated).toLocaleTimeString();
  }
  document.getElementById('footerFrames').textContent =
    (data.frames_analyzed||0).toLocaleString();

  // Charts
  if (data.density_history && data.density_history.length > 1)
    updateLineChart(data.density_history);
  updateDistChart(data.vehicle_distribution || {});
}

// ─── Gauge ───────────────────────────────────────
function updateGauge(score, density) {
  const arc   = document.getElementById('gaugeArc');
  const val   = document.getElementById('gaugeVal');
  const label = document.getElementById('densityLabel');
  const circ  = 251.2;
  arc.style.strokeDasharray = `${(score/100)*circ} ${circ}`;
  const colorMap = {
    'FREE FLOW':'#00ff88','LOW':'#30d158','MODERATE':'#ffcc00',
    'HIGH':'#ff9500','CRITICAL':'#ff2d55'
  };
  arc.style.stroke   = colorMap[density] || '#00e5ff';
  val.textContent    = score;
  label.textContent  = density || '—';
  label.style.color  = colorMap[density] || '#00e5ff';
}

// ─── Signal ──────────────────────────────────────
function updateSignal(rec, time, count) {
  const sigRed    = document.getElementById('sigRed');
  const sigYellow = document.getElementById('sigYellow');
  const sigGreen  = document.getElementById('sigGreen');
  [sigRed,sigYellow,sigGreen].forEach(el => el.classList.remove('active'));
  if (!rec || rec==='AWAITING DATA') return;
  document.getElementById('signalRec').textContent  = rec;
  document.getElementById('signalTime').textContent = time + 's';
  const lower = rec.toLowerCase();
  if (lower.includes('green')) {
    sigGreen.classList.add('active');
    document.getElementById('sigReason').textContent =
      `${count} vehicles → Green phase`;
  } else if (lower.includes('yellow')) {
    sigYellow.classList.add('active');
    document.getElementById('sigReason').textContent =
      `${count} vehicles → Extended green`;
  } else if (lower.includes('red')) {
    sigRed.classList.add('active');
    document.getElementById('sigReason').textContent =
      `${count} vehicles → Maximum green`;
  }
}

// ─── Accident Risk ───────────────────────────────
function updateRisk(risk) {
  const fill  = document.getElementById('riskFill');
  const label = document.getElementById('riskLabel');
  const map   = {'LOW':[15,'#00ff88'],'MODERATE':[50,'#ffcc00'],'HIGH':[85,'#ff2d55']};
  const [pct,color] = map[risk] || [0,'#4a5d7a'];
  fill.style.width  = pct+'%';
  label.textContent = risk || '—';
  label.style.color = color;
}

// ─── Live Indicator ──────────────────────────────
function setLiveStatus(active, text='LIVE') {
  const li = document.getElementById('liveIndicator');
  const lt = document.getElementById('liveText');
  li.classList.toggle('active', active);
  lt.textContent = active ? text : (text==='PAUSED' ? 'PAUSED' : 'STANDBY');
}

// ─── Number Animation ────────────────────────────
const currentVals = {};
function animateNumber(id, target) {
  if (currentVals[id]===target) return;
  const el = document.getElementById(id);
  if (!el) return;
  currentVals[id] = target;
  el.textContent  = target;
}

// ─── Line Chart ──────────────────────────────────
let lineCtx;
function initLineChart() {
  lineCtx = document.getElementById('densityChart').getContext('2d');
}

function updateLineChart(history) {
  if (!lineCtx) initLineChart();
  const canvas = document.getElementById('densityChart');
  const w = canvas.offsetWidth||280, h = 120;
  canvas.width=w; canvas.height=h;
  const pts = history.slice(-40);
  lineCtx.clearRect(0,0,w,h);

  lineCtx.strokeStyle='rgba(30,39,55,0.8)'; lineCtx.lineWidth=1;
  for(let i=0;i<=4;i++){
    const y=(i/4)*h;
    lineCtx.beginPath(); lineCtx.moveTo(0,y); lineCtx.lineTo(w,y); lineCtx.stroke();
  }
  if(pts.length<2) return;
  const maxVal=Math.max(...pts.map(p=>p.density),10);
  const xStep=w/(pts.length-1);
  const grad=lineCtx.createLinearGradient(0,0,0,h);
  grad.addColorStop(0,'rgba(0,229,255,0.3)');
  grad.addColorStop(1,'rgba(0,229,255,0)');
  lineCtx.beginPath();
  pts.forEach((p,i)=>{
    const x=i*xStep, y=h-(p.density/maxVal)*(h-10)-5;
    i===0?lineCtx.moveTo(x,y):lineCtx.lineTo(x,y);
  });
  const lx=(pts.length-1)*xStep, ly=h-(pts[pts.length-1].density/maxVal)*(h-10)-5;
  lineCtx.lineTo(lx,h); lineCtx.lineTo(0,h);
  lineCtx.fillStyle=grad; lineCtx.fill();
  lineCtx.beginPath();
  pts.forEach((p,i)=>{
    const x=i*xStep, y=h-(p.density/maxVal)*(h-10)-5;
    i===0?lineCtx.moveTo(x,y):lineCtx.lineTo(x,y);
  });
  lineCtx.strokeStyle='#00e5ff'; lineCtx.lineWidth=2; lineCtx.stroke();
  lineCtx.beginPath();
  lineCtx.arc(lx,ly,4,0,Math.PI*2);
  lineCtx.fillStyle='#00e5ff'; lineCtx.fill();
}

// ─── Distribution Chart ──────────────────────────
function updateDistChart(dist) {
  const canvas=document.getElementById('distChart');
  const w=canvas.offsetWidth||280, h=120;
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,w,h);
  const items=[
    {label:'CARS',   value:dist.cars||0,   color:'#00ff88'},
    {label:'BIKES',  value:dist.bikes||0,  color:'#ff9500'},
    {label:'BUSES',  value:dist.buses||0,  color:'#00e5ff'},
    {label:'TRUCKS', value:dist.trucks||0, color:'#7b2fff'},
  ];
  const maxVal=Math.max(...items.map(i=>i.value),1);
  const barW=Math.floor((w-40)/items.length)-8;
  items.forEach((item,idx)=>{
    const x=10+idx*(barW+8);
    const barH=Math.max((item.value/maxVal)*(h-35),2);
    const y=h-barH-20;
    ctx.shadowColor=item.color; ctx.shadowBlur=8;
    ctx.fillStyle=item.color+'33';
    ctx.fillRect(x,y,barW,barH);
    ctx.shadowBlur=0;
    ctx.fillStyle=item.color;
    ctx.fillRect(x+2,y,barW-4,barH);
    ctx.fillStyle='#4a5d7a';
    ctx.font='8px JetBrains Mono';
    ctx.textAlign='center';
    ctx.fillText(item.label,x+barW/2,h-6);
    ctx.fillStyle='#fff';
    ctx.font='bold 11px JetBrains Mono';
    ctx.fillText(item.value,x+barW/2,y-4);
  });
}

// ─── Toast ───────────────────────────────────────
function showToast(message, type='info') {
  const existing=document.querySelector('.toast');
  if(existing) existing.remove();
  const toast=document.createElement('div');
  toast.className='toast toast-'+type;
  toast.textContent=message;
  toast.style.cssText=`
    position:fixed;bottom:60px;right:24px;z-index:9999;
    padding:10px 18px;border-radius:6px;
    font-family:var(--font-mono);font-size:12px;font-weight:600;letter-spacing:1px;
    background:${type==='success'?'#0d2b1d':type==='error'?'#2b0d14':'#0d1520'};
    border:1px solid ${type==='success'?'#00ff88':type==='error'?'#ff2d55':'#00e5ff'};
    color:${type==='success'?'#00ff88':type==='error'?'#ff2d55':'#00e5ff'};
    animation:fadeIn 0.3s ease;transition:opacity 0.3s;
  `;
  document.body.appendChild(toast);
  setTimeout(()=>{toast.style.opacity='0';setTimeout(()=>toast.remove(),300);},3000);
}

// ─── Init ────────────────────────────────────────
initLineChart();
updateDistChart({});