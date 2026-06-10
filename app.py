import os
import cv2
import time
import threading
import numpy as np
from flask import Flask, render_template, request, jsonify, Response
from flask_cors import CORS
from collections import defaultdict, deque
from datetime import datetime
import random

print("RUNNING THE CORRECT APP.PY")
app = Flask(__name__)
CORS(app)
app.config['UPLOAD_FOLDER'] = 'uploads'
app.config['MAX_CONTENT_LENGTH'] = 500 * 1024 * 1024

# ─── Global State ─────────────────────────────────────────────────────────────
analysis_state = {
    'running': False, 'paused': False,
    'video_path': None, 'current_frame': 0,
    'total_frames': 0, 'fps': 0, 'progress': 0,
}

traffic_data = {
    'total_vehicles': 0, 'cars': 0, 'bikes': 0, 'buses': 0, 'trucks': 0,
    'density': 'LOW', 'density_score': 0,
    'signal_recommendation': 'GREEN - 15s', 'signal_time': 15,
    'emergency_detected': False, 'emergency_type': '',
    'accident_detected': False, 'accident_confidence': 0,
    'accident_risk': 'LOW', 'frames_analyzed': 0,
    'vehicle_history': [], 'density_history': [],
    'vehicle_distribution': {'cars': 0, 'bikes': 0, 'buses': 0, 'trucks': 0},
    'last_updated': None,
}

# Accident hold timer — stored separately (not sent to frontend)
accident_hold_until = 0.0

frame_buffer = deque(maxlen=1)
lock = threading.Lock()
model = None

# ─── COCO Classes ─────────────────────────────────────────────────────────────
# FIX 3+4: Added bicycle(1), improved class mapping
# COCO vehicle class ids:
#   1 = bicycle, 2 = car, 3 = motorcycle, 5 = bus, 7 = truck
# We detect both bicycle AND motorcycle as "bikes"
# We use box SIZE to separate car vs truck (avoid false truck detections)

VEHICLE_CLASSES = {1: 'bikes', 2: 'cars', 3: 'bikes', 5: 'buses', 7: 'trucks'}
COCO_NAMES = {
    1: 'bicycle', 2: 'car', 3: 'motorcycle',
    5: 'bus', 7: 'truck', 0: 'person', 9: 'traffic light'
}
BOX_COLORS = {
    1: (255, 200, 0),   # bicycle - gold
    2: (0, 255, 80),    # car - green
    3: (255, 165, 0),   # motorcycle - orange
    5: (0, 120, 255),   # bus - blue
    7: (200, 0, 255),   # truck - purple
}

# FIX 4: Minimum box area to count as truck (avoids big cars being trucks)
# Truck must be significantly larger than a car
TRUCK_MIN_AREA_RATIO = 0.015  # must be >1.5% of frame area

# ─── Density ──────────────────────────────────────────────────────────────────
def calculate_density(count):
    if count <= 5:    return 'FREE FLOW', count*2,        'GREEN - 15s',  15
    elif count <= 15: return 'LOW',        min(count*5,40),'GREEN - 20s',  20
    elif count <= 25: return 'MODERATE',   min(count*3,60),'YELLOW - 30s', 30
    elif count <= 40: return 'HIGH',       min(count*2,80),'RED - 45s',    45
    else:             return 'CRITICAL',   95,             'RED - 60s',    60

# ─── Ambulance Detection ──────────────────────────────────────────────────────
def detect_ambulance_by_color(frame, box):
    x1, y1, x2, y2 = box
    h, w = frame.shape[:2]
    x1, y1 = max(0,x1), max(0,y1)
    x2, y2 = min(w,x2), min(h,y2)
    if x2<=x1 or y2<=y1: return False, 0.0
    roi = frame[y1:y2, x1:x2]
    if roi.size == 0: return False, 0.0
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    white_mask  = cv2.inRange(hsv, (0,0,180),   (180,40,255))
    red_mask1   = cv2.inRange(hsv, (0,120,70),   (10,255,255))
    red_mask2   = cv2.inRange(hsv, (170,120,70), (180,255,255))
    red_mask    = cv2.bitwise_or(red_mask1, red_mask2)
    yellow_mask = cv2.inRange(hsv, (15,100,150), (35,255,255))
    total = roi.shape[0] * roi.shape[1]
    white_r  = np.sum(white_mask>0)  / total
    red_r    = np.sum(red_mask>0)    / total
    yellow_r = np.sum(yellow_mask>0) / total
    score = 0.0
    if white_r  > 0.40: score += 0.5
    if white_r  > 0.55: score += 0.2
    if red_r    > 0.03: score += 0.2
    if yellow_r > 0.05: score += 0.1
    return score >= 0.6, round(score, 2)

# ─── Accident Detector ────────────────────────────────────────────────────────
class AccidentDetector:
    def __init__(self):
        self.prev_frame      = None
        self.overlap_history = deque(maxlen=15)
        self.motion_history  = deque(maxlen=20)

    def iou(self, b1, b2):
        xa = max(b1[0],b2[0]); ya = max(b1[1],b2[1])
        xb = min(b1[2],b2[2]); yb = min(b1[3],b2[3])
        inter = max(0,xb-xa)*max(0,yb-ya)
        a1 = (b1[2]-b1[0])*(b1[3]-b1[1])
        a2 = (b2[2]-b2[0])*(b2[3]-b2[1])
        union = a1+a2-inter
        return inter/union if union>0 else 0

    def detect(self, frame, boxes):
        confidence = 0.0
        reasons    = []

        # Signal 1: box overlap
        max_iou = 0.0
        for i in range(len(boxes)):
            for j in range(i+1, len(boxes)):
                max_iou = max(max_iou, self.iou(boxes[i], boxes[j]))
        self.overlap_history.append(max_iou)
        if np.mean(self.overlap_history) > 0.15:
            confidence += 0.35; reasons.append("vehicle overlap")

        # Signal 2: optical flow
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if self.prev_frame is not None:
            flow = cv2.calcOpticalFlowFarneback(
                self.prev_frame, gray, None, 0.5, 3, 15, 3, 5, 1.2, 0)
            mag, _ = cv2.cartToPolar(flow[...,0], flow[...,1])
            self.motion_history.append(float(np.mean(mag)))
            if len(self.motion_history) >= 10:
                recent  = np.mean(list(self.motion_history)[-5:])
                earlier = np.mean(list(self.motion_history)[:5])
                if earlier > 2.0 and recent < 0.8:
                    confidence += 0.30; reasons.append("sudden stop")
                if np.std(list(self.motion_history)[-10:]) > 2.5:
                    confidence += 0.15; reasons.append("chaotic motion")
        self.prev_frame = gray

        # Signal 3: abnormal aspect ratio
        for box in boxes:
            bw = box[2]-box[0]; bh = box[3]-box[1]
            if bh == 0: continue
            r = bw/bh
            if r > 4.5 or r < 0.5:
                confidence += 0.20; reasons.append("abnormal angle"); break

        return confidence >= 0.45, min(round(confidence,2),1.0), ", ".join(reasons)

accident_detector = AccidentDetector()

# ─── Model Loader ─────────────────────────────────────────────────────────────
def load_model():
    global model
    try:
        from ultralytics import YOLO
        model = YOLO('yolov8s.pt')
        print("✅ YOLOv8 loaded")
        return True
    except Exception as e:
        print(f"⚠️  Demo mode: {e}")
        return False

# ─── Accident Hold Helper ─────────────────────────────────────────────────────
# FIX 1: Proper 5-second hold using a global timer variable
def update_accident_hold(acc_found, acc_conf):
    global accident_hold_until
    if acc_found:
        accident_hold_until = time.time() + 5.0  # hold for 5 seconds
    still_active = time.time() < accident_hold_until
    return still_active, (acc_conf if acc_found else traffic_data.get('accident_confidence', 0))

# ─── Frame Size for Speed ─────────────────────────────────────────────────────
# FIX 2: Resize frame to 640x360 before YOLO for 2x speed boost
PROCESS_WIDTH = 1280
PROCESS_HEIGHT = 720

# ─── Demo Analyze ─────────────────────────────────────────────────────────────
def demo_analyze(video_path):
    global traffic_data, analysis_state
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        analysis_state['running'] = False; return

    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    analysis_state.update({'total_frames': total_frames, 'fps': fps})

    frame_count   = 0
    vehicle_counts= deque(maxlen=10)
    acc_det       = AccidentDetector()

    while analysis_state['running']:
        if analysis_state['paused']:
            time.sleep(0.1); continue

        ret, frame = cap.read()
        if not ret:
            cap.set(cv2.CAP_PROP_POS_FRAMES, 0); frame_count=0; continue

        frame_count += 1
        analysis_state['current_frame'] = frame_count
        analysis_state['progress'] = int((frame_count/max(total_frames,1))*100)

        # FIX 2: resize for speed
        frame = cv2.resize(frame, (PROCESS_WIDTH, PROCESS_HEIGHT))
        h, w  = frame.shape[:2]

        # FIX 2: process every 6th frame
        if frame_count % 6 == 0:
            n_cars   = random.randint(3,18)
            n_bikes  = random.randint(1,10)  # FIX 3: more bikes
            n_buses  = random.randint(0,3)
            n_trucks = random.randint(0,2)
            total    = n_cars+n_bikes+n_buses+n_trucks
            vehicle_counts.append(total)
            avg_total= int(np.mean(vehicle_counts))
            density, score, signal, sig_time = calculate_density(avg_total)

            sim_boxes = []
            colors_map= {'car':(0,255,80),'motorcycle':(255,165,0),'bus':(0,120,255),'truck':(200,0,255)}
            demo_list = (
                [('car',       colors_map['car'])]*n_cars +
                [('motorcycle',colors_map['motorcycle'])]*n_bikes +
                [('bus',       colors_map['bus'])]*n_buses +
                [('truck',     colors_map['truck'])]*n_trucks
            )
            for label, color in demo_list[:25]:
                x1=random.randint(0,w-100); y1=random.randint(0,h-70)
                x2=x1+random.randint(50,100); y2=y1+random.randint(35,70)
                sim_boxes.append((x1,y1,x2,y2))
                cv2.rectangle(frame,(x1,y1),(x2,y2),color,2)
                cv2.putText(frame,label,(x1,y1-5),cv2.FONT_HERSHEY_SIMPLEX,0.4,color,1)

            acc_found, acc_conf, _ = acc_det.detect(frame, sim_boxes)
            acc_active, disp_conf  = update_accident_hold(acc_found, acc_conf)
            emergency = random.random() < 0.02
            emg_type  = 'AMBULANCE' if emergency else ''
            _draw_overlay(frame,avg_total,density,signal,acc_active,disp_conf,emergency,emg_type,h,w)

            with lock:
                traffic_data.update({
                    'total_vehicles': avg_total, 'cars': n_cars,
                    'bikes': n_bikes, 'buses': n_buses, 'trucks': n_trucks,
                    'density': density, 'density_score': score,
                    'signal_recommendation': signal, 'signal_time': sig_time,
                    'emergency_detected': emergency, 'emergency_type': emg_type,
                    'accident_detected': acc_active,
                    'accident_confidence': disp_conf,
                    'accident_risk': 'HIGH' if avg_total>35 else 'MODERATE' if avg_total>20 else 'LOW',
                    'frames_analyzed': frame_count,
                    'last_updated': datetime.now().isoformat(),
                    'vehicle_distribution': {'cars':n_cars,'bikes':n_bikes,'buses':n_buses,'trucks':n_trucks},
                })
                traffic_data['density_history'].append(
                    {'time':datetime.now().strftime('%H:%M:%S'),'count':avg_total,'density':score})
                if len(traffic_data['density_history'])>60:
                    traffic_data['density_history']=traffic_data['density_history'][-60:]

        _, buf = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY,55])
        with lock: frame_buffer.append(buf.tobytes())
        time.sleep(1/fps)

    cap.release()
    analysis_state['running'] = False

# ─── YOLO Analyze ─────────────────────────────────────────────────────────────
def yolo_analyze(video_path):
    global traffic_data, analysis_state, model
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        analysis_state['running'] = False; return

    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    analysis_state.update({'total_frames': total_frames, 'fps': fps})

    frame_count    = 0
    vehicle_counts = deque(maxlen=10)
    acc_det        = AccidentDetector()

    while analysis_state['running']:
        if analysis_state['paused']:
            time.sleep(0.1); continue

        ret, frame = cap.read()
        if not ret:
            cap.set(cv2.CAP_PROP_POS_FRAMES,0); frame_count=0; continue

        frame_count += 1
        analysis_state['current_frame'] = frame_count
        analysis_state['progress'] = int((frame_count/max(total_frames,1))*100)

        # FIX 2: resize for speed boost
        frame = cv2.resize(frame, (PROCESS_WIDTH, PROCESS_HEIGHT))
        h, w  = frame.shape[:2]
        frame_area = h * w

        # FIX 2: process every 6th frame
        if frame_count % 2 == 0:
            results = model.track(
                frame, persist=True,
                classes=list(VEHICLE_CLASSES.keys()),
                verbose=False, conf=0.30, iou=0.45  # FIX 3: lower conf catches more bikes
            )
            counts   = defaultdict(int)
            boxes_xy = []
            emergency= False
            emg_type = ''

            if results[0].boxes is not None:
                for box in results[0].boxes:
                    cls_id       = int(box.cls[0])
                    conf         = float(box.conf[0])
                    x1,y1,x2,y2 = map(int, box.xyxy[0])
                    box_area     = (x2-x1)*(y2-y1)
                    boxes_xy.append((x1,y1,x2,y2))

                    # FIX 4: if YOLO says truck but box is small → reclassify as car
                    if cls_id == 7:
                        ratio = box_area / frame_area
                        if ratio < TRUCK_MIN_AREA_RATIO:
                            cls_id = 2  # treat as car

                    if cls_id in VEHICLE_CLASSES:
                        counts[VEHICLE_CLASSES[cls_id]] += 1

                    # Ambulance check
                    if cls_id in (5, 7):
                        is_amb, amb_score = detect_ambulance_by_color(frame,(x1,y1,x2,y2))
                        if is_amb:
                            emergency=True; emg_type=f'AMBULANCE ({amb_score})'
                            cv2.rectangle(frame,(x1,y1),(x2,y2),(0,0,255),3)
                            cv2.putText(frame,'AMBULANCE',(x1,y1-10),
                                        cv2.FONT_HERSHEY_SIMPLEX,0.6,(0,0,255),2)
                            continue

                    color = BOX_COLORS.get(cls_id,(200,200,200))
                    cv2.rectangle(frame,(x1,y1),(x2,y2),color,2)
                    label = COCO_NAMES.get(cls_id,'vehicle')
                    cv2.putText(frame,f'{label} {conf:.2f}',(x1,y1-5),
                                cv2.FONT_HERSHEY_SIMPLEX,0.4,color,1)

            total = sum(counts.values())
            vehicle_counts.append(total)
            avg_total = int(np.mean(vehicle_counts))
            density, score, signal, sig_time = calculate_density(avg_total)

            acc_found, acc_conf, _ = acc_det.detect(frame, boxes_xy)
            acc_active, disp_conf  = update_accident_hold(acc_found, acc_conf)

            if acc_active:
                cv2.rectangle(frame,(5,5),(w-5,h-5),(0,0,255),4)
                cv2.putText(frame,f'ACCIDENT DETECTED {int(disp_conf*100)}%',
                            (10,h-15),cv2.FONT_HERSHEY_SIMPLEX,0.7,(0,0,255),2)

            _draw_overlay(frame,avg_total,density,signal,acc_active,disp_conf,emergency,emg_type,h,w)

            with lock:
                traffic_data.update({
                    'total_vehicles': avg_total,
                    'cars':   counts.get('cars',0),
                    'bikes':  counts.get('bikes',0),
                    'buses':  counts.get('buses',0),
                    'trucks': counts.get('trucks',0),
                    'density': density, 'density_score': score,
                    'signal_recommendation': signal, 'signal_time': sig_time,
                    'emergency_detected': emergency, 'emergency_type': emg_type,
                    'accident_detected':   acc_active,
                    'accident_confidence': disp_conf,
                    'accident_risk': 'HIGH' if avg_total>35 else 'MODERATE' if avg_total>20 else 'LOW',
                    'frames_analyzed': frame_count,
                    'last_updated': datetime.now().isoformat(),
                    'vehicle_distribution': dict(counts),
                })
                traffic_data['density_history'].append(
                    {'time':datetime.now().strftime('%H:%M:%S'),'count':avg_total,'density':score})
                if len(traffic_data['density_history'])>60:
                    traffic_data['density_history']=traffic_data['density_history'][-60:]

        _, buf = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY,55])
        with lock: frame_buffer.append(buf.tobytes())
        time.sleep(1/fps)

    cap.release()
    analysis_state['running'] = False

# ─── Overlay Helper ───────────────────────────────────────────────────────────
def _draw_overlay(frame, total, density, signal, acc, acc_conf, emg, emg_type, h, w):
    cv2.rectangle(frame,(0,0),(300,95),(0,0,0),-1)
    for i,(txt,col) in enumerate([
        (f"VEHICLES : {total}",  (0,255,255)),
        (f"DENSITY  : {density}",(0,200,255)),
        (f"SIGNAL   : {signal}", (0,255,120)),
    ]):
        cv2.putText(frame,txt,(10,25+i*25),cv2.FONT_HERSHEY_SIMPLEX,0.65,col,2)
    if acc:
        cv2.rectangle(frame,(0,h-55),(w,h),(60,0,0),-1)
        cv2.putText(frame,f'ACCIDENT DETECTED  confidence:{int(acc_conf*100)}%',
                    (10,h-20),cv2.FONT_HERSHEY_SIMPLEX,0.65,(0,0,255),2)
    if emg:
        y0 = h-110 if acc else h-55
        y1 = h-55  if acc else h
        cv2.rectangle(frame,(0,y0),(w,y1),(0,50,0),-1)
        cv2.putText(frame,f'EMERGENCY: {emg_type}',(10,y0+30),
                    cv2.FONT_HERSHEY_SIMPLEX,0.65,(0,255,80),2)

# ─── Routes ───────────────────────────────────────────────────────────────────
@app.route('/')
def index(): return render_template('index.html')

@app.route('/upload', methods=['POST'])
def upload_video():
    if 'video' not in request.files: return jsonify({'error':'No file'}),400
    file = request.files['video']
    os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)
    path = os.path.join(app.config['UPLOAD_FOLDER'],'traffic.mp4')
    file.save(path)
    cap = cv2.VideoCapture(path)
    dur = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)/max(cap.get(cv2.CAP_PROP_FPS),1))
    cap.release()
    return jsonify({'success':True,'path':path,'duration':dur})

@app.route('/start', methods=['POST'])
def start_analysis():
    global analysis_state, traffic_data, accident_detector, accident_hold_until
    video_path = request.json.get('video_path','uploads/traffic.mp4')
    if not os.path.exists(video_path): return jsonify({'error':'Video not found'}),404
    if analysis_state['running']:      return jsonify({'error':'Already running'}),400
    analysis_state.update({'running':True,'paused':False,'video_path':video_path})
    traffic_data['density_history'] = []
    traffic_data['frames_analyzed'] = 0
    accident_hold_until = 0.0
    accident_detector   = AccidentDetector()
    fn = yolo_analyze if model else demo_analyze
    threading.Thread(target=fn, args=(video_path,), daemon=True).start()
    return jsonify({'success':True,'mode':'YOLO' if model else 'DEMO'})

@app.route('/stop', methods=['POST'])
def stop_analysis():
    analysis_state['running'] = False
    return jsonify({'success':True})

@app.route('/pause', methods=['POST'])
def toggle_pause():
    analysis_state['paused'] = not analysis_state['paused']
    return jsonify({'paused': analysis_state['paused']})

@app.route('/data')
def get_data():
    with lock:
        d = dict(traffic_data)
        d['analysis_state'] = dict(analysis_state)
        d['model_loaded']   = model is not None
    return jsonify(d)

@app.route('/video_feed')
def video_feed():
    def gen():
        while True:
            with lock:
                if frame_buffer:
                    yield (b'--frame\r\nContent-Type: image/jpeg\r\n\r\n'
                           + frame_buffer[-1] + b'\r\n')
            time.sleep(0.04)
    return Response(gen(), mimetype='multipart/x-mixed-replace; boundary=frame')

@app.route('/status')
def status():
    return jsonify({
        'running':  analysis_state['running'],
        'paused':   analysis_state['paused'],
        'progress': analysis_state['progress'],
        'frame':    analysis_state['current_frame'],
        'total':    analysis_state['total_frames'],
        'fps':      analysis_state['fps'],
        'model':    'YOLOv8' if model else 'DEMO',
    })

if __name__ == '__main__':
    load_model()
    os.makedirs('uploads', exist_ok=True)
    print("🚦 Traffic Analyzer → http://localhost:5000")
    app.run(debug=False, threaded=True, port=5000)