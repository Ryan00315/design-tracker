import { initializeApp } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-app.js";
import { 
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  updatePassword, createUserWithEmailAndPassword, sendPasswordResetEmail,
  setPersistence, browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/10.9.0/firebase-auth.js";
import { 
  getFirestore, doc, getDoc, setDoc, deleteDoc, collection, addDoc, updateDoc, 
  query, where, onSnapshot, serverTimestamp 
} from "https://www.gstatic.com/firebasejs/10.9.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBToAzkMoWVnWYIZnhdplJ50P6G9n6ZUtE",
  authDomain: "design-tracker-96d1e.firebaseapp.com",
  projectId: "design-tracker-96d1e",
  storageBucket: "design-tracker-96d1e.firebasestorage.app",
  messagingSenderId: "277352763092",
  appId: "1:277352763092:web:f4ebc36c496b81f498f541",
  measurementId: "G-WLKSM8JS99"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch((error) => console.log("Persistence Error:", error));
const db = getFirestore(app);

const roleNames = { admin: "系統管理員", top_manager: "最高級主管", senior_manager: "高級主管", manager: "主管", assistant_manager: "副主管", staff: "人員" };
let departmentList = ["總經理室", "企劃部", "業務部", "設計部", "品檢部", "採購部", "廠部"];

let currentUserData = { role: "staff", name: "", dept: "設計部", canEdit: false };
let allUsersList = [];

let viewingUserId = null; 
let allProjectsData = [];
let allAdHocData = [];
let allWeeklyData = [];
let myCalendarTodos = [];
let projectTemplates = Array.from({length: 5}, (_, i) => ({ id: i, name: `模板${i+1}`, tasks: [] }));

let currentFilter = 'ongoing'; 
let selectedProjectId = 'SUMMARY'; 
let ganttInstance = null;
let summaryGanttInstance = null;
let currentWeeklyReportId = null;
let isEditMode = false;

let calCurrentYear = new Date().getFullYear();
let calCurrentMonth = new Date().getMonth();
let activeCalDateStr = null;
let showCompletedTodos = true;

const taiwanHolidayMap = {
  '01-01': '元旦', '01-02': '彈性放假', '02-15': '小年夜', '02-16': '除夕',
  '02-17': '春節初一', '02-18': '初二', '02-19': '初三', '02-20': '補假',
  '02-27': '228連假', '02-28': '和平紀念日', '04-03': '清明補假', '04-04': '兒童節',
  '04-05': '清明節', '04-06': '補假', '05-01': '勞動節', '06-19': '端午節',
  '09-25': '中秋節', '09-28': '教師節', '10-09': '國慶補假', '10-10': '國慶日',
  '10-25': '光復節', '10-26': '補假', '12-25': '行憲紀念日'
};

function isHolidayOrWeekend(dateObj) {
  const day = dateObj.getDay();
  if (day === 0 || day === 6) return true; // 週末 (六、日)
  
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  const mmdd = `${m}-${d}`;
  return !!taiwanHolidayMap[mmdd]; // 國定假日
}

// 🌟 1. 監聽並即時同步雲端部門清單
function initDepartmentsListener() {
  const deptDocRef = doc(db, "settings", "departments");
  onSnapshot(deptDocRef, (docSnap) => {
    if (docSnap.exists() && Array.isArray(docSnap.data().list)) {
      departmentList = docSnap.data().list;
    } else {
      // 若雲端尚未初始化，則將預設部門寫入
      setDoc(deptDocRef, { list: departmentList });
    }
    // 更新所有相關介面（人員選單、開案勾選框、組織架構等）
    updateAllDeptDropdowns();
  });
}

// 🌟 2. 新增部門功能 (供管理員點擊)
window.addNewDepartment = async () => {
  if (currentUserData.role !== 'admin') return alert("權限不足：只有系統管理員可以新增部門！");
  
  const input = document.getElementById("new-dept-name-input");
  const newDeptName = input ? input.value.trim() : "";
  
  if (!newDeptName) return alert("請輸入欲新增的部門名稱！");
  if (departmentList.includes(newDeptName)) return alert("該部門已存在！");

  try {
    const updatedList = [...departmentList, newDeptName];
    await setDoc(doc(db, "settings", "departments"), { list: updatedList }, { merge: true });
    
    if (input) input.value = "";
    alert(`🎉 部門【${newDeptName}】已成功新增！`);
  } catch (err) {
    alert("新增部門失敗：" + err.message);
  }
};

// 🌟 3. 動態更新畫面上的所有部門選單
function updateAllDeptDropdowns() {
  // 1) 更新「新增人員」彈窗/表單的部門下拉選單
  const newUserDept = document.getElementById("new-user-dept");
  if (newUserDept) {
    const curVal = newUserDept.value;
    newUserDept.innerHTML = departmentList.map(d => `<option value="${d}">${d}</option>`).join('');
    if (departmentList.includes(curVal)) newUserDept.value = curVal;
  }

  // 2) 更新「編輯人員」彈窗的部門下拉選單
  const editUserDept = document.getElementById("edit-user-dept");
  if (editUserDept) {
    const curVal = editUserDept.value;
    editUserDept.innerHTML = departmentList.map(d => `<option value="${d}">${d}</option>`).join('');
    if (departmentList.includes(curVal)) editUserDept.value = curVal;
  }

  // 3) 重新整理各處選單
  if (typeof renderCollabCheckboxes === 'function') renderCollabCheckboxes();
  if (typeof renderOrgChart === 'function') renderOrgChart();
  if (typeof renderProjects === 'function') renderProjects();

  // 🌟 關鍵新增：部門變更時，立即重繪左側「人員檢視切換」列表！
  if (typeof loadSidebarSubordinates === 'function' && currentUserData.role !== 'staff') {
    loadSidebarSubordinates();
  }
}

function getTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function getUserDept(uid) {
    if (!uid) return "設計部";
    if (uid === auth.currentUser?.uid) return currentUserData.dept || "設計部";
    const u = allUsersList.find(x => x.uid === uid);
    return u ? (u.dept || "設計部") : "設計部";
}

// 🌟 產生全體同仁選單（具備部門動態提取與防呆，絕不拋錯卡死）
function getSubProjectAssigneeOptions(selectedUid = "") {
  const currentUid = auth.currentUser?.uid || "";
  const activeUid = selectedUid || currentUid;
  const userList = (typeof allUsersList !== 'undefined' && Array.isArray(allUsersList)) ? allUsersList : [];

  // 🌟 核心修復：動態合併「系統設定部門」與「人員實際所屬部門」
  let deptArr = Array.from(new Set([
    ...(typeof departmentList !== 'undefined' && Array.isArray(departmentList) ? departmentList : []),
    ...userList.map(u => u.dept || "未指定部門")
  ]));

  if (deptArr.length === 0) deptArr = ["企劃部", "設計部", "採購部", "品保部", "管理部"];

  let options = '<option value="">-- 請選擇負責人 (預設本人) --</option>';
  deptArr.forEach(dept => {
    const deptUsers = userList.filter(u => (u.dept || "未指定部門") === dept);
    if (deptUsers.length > 0) {
      options += `<optgroup label="🏢 ${dept}">`;
      deptUsers.forEach(u => {
        const isSelected = (u.uid === activeUid) ? "selected" : "";
        options += `<option value="${u.uid}" ${isSelected}>${u.name} (${dept})</option>`;
      });
      options += `</optgroup>`;
    }
  });
  return options;
}

function initDynamicUI() {
  if (document.getElementById('custom-dynamic-ui-style')) return;

  const style = document.createElement('style');
  style.id = 'custom-dynamic-ui-style';
  style.innerHTML = `
    :root { --font-scale: 1.2; }
    .tab-pane { zoom: var(--font-scale, 1.2); }
    body.font-md { --font-scale: 1.5 !important; }
    body.font-lg { --font-scale: 1.8 !important; }
    
    /* 🌟 天數輸入框：僅移除微調按鈕，寬高交由 HTML 結構統一控制 */
    input.task-days::-webkit-inner-spin-button, 
    input.task-days::-webkit-outer-spin-button { 
      -webkit-appearance: none !important; 
      margin: 0 !important; 
    }
    input.task-days {
      -moz-appearance: textfield !important;
      text-align: center !important;
    }
    
    /* 🌟 全系統彈跳視窗 (Modal) 自動隨「小、中、大」等比放大字體與視窗寬度 */
    .modal-box {
      font-size: calc(14px * (var(--font-scale, 1.2) / 1.2)) !important;
      transition: width 0.2s ease, max-width 0.2s ease, font-size 0.2s ease;
      box-sizing: border-box !important;
    }

    /* 視窗內所有輸入框、標籤、按鈕、表格與單元格的字級等比調大 */
    .modal-box .form-label,
    .modal-box .input-control,
    .modal-box select,
    .modal-box textarea,
    .modal-box button,
    .modal-box .modal-header span,
    .modal-box table,
    .modal-box table th,
    .modal-box table td,
    .modal-box table td span,
    .modal-box table tr {
      font-size: 1em !important;
    }

    .modal-box .modal-header span {
      font-size: 1.15em !important;
    }

    /* 🌟 當外層選「中」：彈窗寬度自動放大 1.15 倍，最大不超過 94vw */
    body.font-md .modal-box {
      width: calc(100% * 1.15) !important;
      max-width: min(94vw, calc(var(--modal-orig-max, 600px) * 1.15)) !important;
    }
    /* 專案彈窗專用 */
    body.font-md #general-edit-modal .modal-box,
    body.font-md #project-subproject-modal .modal-box {
      max-width: min(94vw, 850px) !important;
    }
    body.font-lg #general-edit-modal .modal-box,
    body.font-lg #project-subproject-modal .modal-box {
      max-width: min(96vw, 1000px) !important;
    }

    /* 🌟 週報詳細內容彈窗：縮小 1/4 寬度 (72vw / 1280px) */
    #weekly-detail-modal .modal-box,
    body.font-md #weekly-detail-modal .modal-box,
    body.font-lg #weekly-detail-modal .modal-box {
      width: 72vw !important;
      max-width: 1280px !important;
    }
    
    /* 🌟 系統手冊彈窗專屬：強制全內文、表格、清單隨外層等比放大縮小 */
    #system-manual-box {
      font-size: calc(13.5px * (var(--font-scale, 1.2) / 1.2)) !important;
    }

    /* 穿透覆蓋行內寫死的 13.5px / 12.5px，讓所有內文直接以 1em 繼承外層放大 */
    #system-manual-box div,
    #system-manual-box table,
    #system-manual-box td,
    #system-manual-box th,
    #system-manual-box ol,
    #system-manual-box li,
    #system-manual-box p,
    #system-manual-box span {
      font-size: inherit !important;
    }

    #system-manual-box h3 {
      font-size: 1.15em !important;
    }

    /* 寬度與高度防爆連動 */
    body.font-md #system-manual-box {
      width: min(65vw, 1080px) !important;
      font-size: calc(15px) !important;
    }
    body.font-lg #system-manual-box {
      width: min(78vw, 1200px) !important;
      font-size: calc(17px) !important;
    }
    
    /* 🌟 KPI 區塊：彈性換行，設定最小寬度防止擠扁成直排 */
    .kpi-row { 
      display: flex !important; 
      flex-wrap: wrap !important; 
      gap: 8px !important; 
      align-items: stretch !important; 
    }
    .kpi-card { 
      flex: 1 1 80px !important; 
      min-width: 80px !important; 
      padding: 8px 10px !important; 
      min-height: unset !important; 
      white-space: nowrap !important;
    }
    .kpi-title { font-size: 12px !important; margin-bottom: 2px !important; }
    .kpi-number { font-size: 20px !important; }

    /* 🌟 專案標籤 Tab：防止按鈕縮減截斷，支援橫向滑動 */
    #project-tabs-container {
      display: flex !important;
      overflow-x: auto !important;
      white-space: nowrap !important;
      gap: 6px !important;
      padding-bottom: 4px !important;
    }
    .proj-tab {
      flex-shrink: 0 !important;
      min-width: max-content !important;
    }

    /* 🌟 1. 面板分配：左側面板加寬 80px (460px ➔ 540px)，甘特圖剛好縮小 2 天 (18天 ➔ 16天) */
    .gantt-master-layout { 
      display: flex !important; 
      width: 100% !important;
      overflow-x: auto !important;
    }
    .gantt-left-panel, .gantt-left-panel-summary { 
      flex: 0 0 540px !important;   /* 👈 加寬 80px，把空間吃過來 */
      min-width: 540px !important; 
      max-width: 540px !important; 
      border-right: 2px solid #e2e8f0 !important; /* 👈 明確垂直分隔線，區隔甘特圖 */
    }
    .gantt-right-panel, .gantt-right-panel-summary { 
      flex: 1 1 420px !important; 
      min-width: 420px !important; 
      padding-left: 4px !important; /* 👈 甘特圖左側微調空隙，防止圖形貼住分隔線 */
    }

    /* 🌟 縮緊「預計日期、預計天數、進度」，多餘空間全數補給「細項名稱」 */
    .col-name { 
      flex: 6.2 !important;         /* 👈 空間擴大，細項名稱能塞更多字 */
      min-width: 220px !important; 
    }
    .col-expected-date { 
      flex: 0.75 !important;        /* 👈 原為 1，縮窄收緊間距 */
      min-width: 52px !important;   /* 👈 原為 60px */
      padding-left: 0px !important; 
      text-align: center !important;
    }
    .col-date { 
      flex: 0.65 !important;        /* 👈 原為 0.9，大幅縮減天數左右空隙 */
      min-width: 40px !important;   /* 👈 原為 48px */
      text-align: center !important; 
    }
    .col-prog { 
      flex: 0.85 !important;        /* 👈 原為 1.1，緊貼天數與後方操作按鈕 */
      min-width: 56px !important;   /* 👈 原為 62px */
      text-align: center !important; 
    }

    /* 🌟 3. 負責人欄位：增加右側安全內距，徹底解決擠到甘特圖左側的問題 */
    .col-owner, .col-sum-owner { 
      flex: 1.5 !important; 
      min-width: 70px !important; 
      text-align: center !important; 
      padding-right: 4px !important; /* 👈 向右空出安全距離，不再貼邊 */
      margin-right: 4px !important;
    }

    /* 電腦版浮動按鈕最小寬度同步跟進 */
    @media (min-width: 851px) {
      .gantt-left-panel, .gantt-left-panel-summary {
        min-width: 540px !important;
      }
    }
    /* 🌟 欄位寬度與間距鎖定，防止文字重疊 */
    .gantt-row, .gantt-row-header {
      display: flex !important;
      align-items: center !important;
      white-space: nowrap !important;
    }
    /* 🌟 總覽欄位優化：起訖日期、總進度、開案者縮小約 1/3 間距並向右靠攏 */
    .col-sum-name { 
      flex: 5.5 !important;           /* 👈 吸收釋放出的空間，大幅提升名稱可見度 */
      min-width: 200px !important; 
      overflow: hidden !important; 
      text-overflow: ellipsis !important; 
    }
    .col-sum-date { 
      flex: 1.3 !important;           /* 👈 由原本的 2 縮減約 1/3 */
      min-width: 65px !important;     /* 👈 縮減最小寬度 */
      text-align: center !important; 
      line-height: 1.25 !important; 
      padding-left: 6px !important;   /* 👈 往右微調靠攏 */
    }
    .col-sum-prog { 
      flex: 1 !important;             /* 👈 由原本的 1.5 縮減 1/3 */
      min-width: 48px !important; 
      text-align: center !important; 
    }
    .col-sum-owner { 
      flex: 1 !important;             /* 👈 由原本的 1.5 縮減 1/3 */
      min-width: 50px !important; 
      text-align: center !important; 
      overflow: hidden !important; 
      text-overflow: ellipsis !important; 
      padding-right: 14px !important; /* 👈 維持右側安全留白，避免貼緊甘特圖 */
    }

    .col-name { 
      flex: 4.2 !important; 
      min-width: 150px !important; 
    }
    .col-expected-date { 
      flex: 1 !important;          /* 👈 由 1.8 縮減至 1，消除多餘空白 */
      min-width: 60px !important;   /* 👈 由 85px 縮減至 60px */
      padding-left: 8px !important; /* 👈 內容整體向右微調靠攏天數 */
    }
    .col-date { 
      flex: 0.9 !important; 
      min-width: 48px !important; 
      text-align: center !important; 
    }
    .col-prog { flex: 1.2 !important; min-width: 65px !important; text-align: center; }
    .col-act { flex: 0.9 !important; min-width: 45px !important; text-align: center; }
    .col-owner { flex: 1.1 !important; min-width: 50px !important; text-align: center; }

    /* 🌟 手機與窄螢幕 (<= 850px) 適配 */
    @media (max-width: 850px) {
      :root { --font-scale: 1 !important; }
      .kpi-row { grid-template-columns: repeat(3, 1fr) !important; }
      .gantt-master-layout { flex-direction: column !important; }
      .gantt-left-panel, .gantt-left-panel-summary { 
        flex: 0 0 100% !important; 
        min-width: 100% !important; 
        max-width: 100% !important; 
        margin-bottom: 16px !important; 
      }
      .gantt-right-panel, .gantt-right-panel-summary { 
        flex: 0 0 100% !important; 
        min-width: 100% !important; 
      }
    }

    /* 🌟 1. 總覽起訖日期：維持正常寬度置中 */
    .col-sum-date { 
      display: flex !important; 
      flex-direction: column !important; 
      justify-content: center !important; 
      align-items: center !important; 
      line-height: 1.25 !important; 
      min-width: 75px !important; 
      text-align: center !important;
    }

    /* 🌟 2. 專案預計日期：縮減寬度並往右靠，大幅消除與天數之間的空隙 */
    .col-expected-date { 
      display: flex !important; 
      flex-direction: column !important; 
      justify-content: center !important; 
      align-items: center !important; 
      line-height: 1.25 !important; 
      min-width: 55px !important;   /* 👈 從 85px 縮小至 55px，直接消弭大間隔 */
      padding-left: 14px !important; /* 👈 內容與標題整體往右靠向「預計天數」 */
      text-align: center !important;
    }

    /* 🌟 電腦版浮動按鈕：100% 維持您原本最習慣的位置（頭切齊日期欄左側，完全不擋字） */
    @media (min-width: 851px) {
      .gantt-row {
        position: relative !important;
      }
      .gantt-row:hover {
        z-index: 30 !important;
      }
      .gantt-row .col-name {
        position: relative !important;
        overflow: visible !important;
      }
      /* 1. 強制文字裁切框永遠正常顯示、不受 hover 浮動卡片樣式影響 */
      .gantt-row .col-name > .name-clip-box,
      .gantt-row:hover .col-name > .name-clip-box {
        display: flex !important;
        position: relative !important;
        left: auto !important;
        top: auto !important;
        transform: none !important;
        background: transparent !important;
        border: none !important;
        box-shadow: none !important;
        padding: 0 !important;
        flex: 1 !important;
        min-width: 0 !important;
        overflow: hidden !important;
        align-items: center !important;
      }
      /* 2. 平常只隱藏「操作按鈕 div」，不隱藏文字框 */
      .gantt-row .col-name > div:not(.name-clip-box) {
        display: none !important;
      }
      /* 3. 滑鼠懸浮時：操作按鈕維持原本「頭切齊日期欄左側」的位置 */
      .gantt-row:hover .col-name > div:not(.name-clip-box) {
        display: inline-flex !important;
        position: absolute !important;
        left: 100% !important;
        right: auto !important;
        top: 50% !important;
        transform: translateY(-50%) !important;
        white-space: nowrap !important;
        width: max-content !important;
        background: #ffffff !important;
        padding: 3px 6px !important;
        border-radius: 6px !important;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18) !important;
        border: 1px solid #cbd5e1 !important;
        z-index: 9999 !important;
      }
      
      .gantt-left-panel, .gantt-left-panel-summary {
        min-width: 380px !important;
      }
        /* 🌟 隱藏 number 輸入框的原生微調箭頭，由全自訂按鍵與滾輪邏輯接管 */
      .col-prog input[type=number]::-webkit-inner-spin-button, 
      .col-prog input[type=number]::-webkit-outer-spin-button { 
        -webkit-appearance: none !important; 
        margin: 0 !important; 
      }
      .col-prog input[type=number] {
        -moz-appearance: textfield !important;
      }
      /* 🌟 電腦版專用：頂部 Header 文字與按鈕放大至與側邊欄相同大小 (14px~15px) */
    @media (min-width: 851px) {
      .top-header {
        min-height: 56px !important;
      }
      /* 1. 左側麵包屑導航 (PMS / 週報填寫) */
      .top-header .breadcrumb {
        font-size: 15px !important;
      }
      .top-header .breadcrumb b {
        font-size: 16px !important;
      }
      #viewing-user-name {
        font-size: 14px !important;
      }

      /* 2. 編輯模式按鈕 */
      #btn-toggle-edit-mode {
        font-size: 14px !important;
        padding: 5px 12px !important;
      }

      /* 3. 字體切換工具列 (字體、小、中、大) */
      #font-size-control-container {
        height: 36px !important;
        padding: 4px 10px !important;
      }
      #font-size-control-container span {
        font-size: 14px !important;
      }
      #font-size-control-container .font-btn {
        font-size: 13.5px !important;
        padding: 3px 10px !important;
      }

      /* 4. 使用者資訊 (頭像、名字、職稱徽章) */
      .user-info-box .avatar {
        width: 36px !important;
        height: 36px !important;
        font-size: 16px !important;
      }
      #user-display-name {
        font-size: 15px !important;
        font-weight: 700 !important;
      }
      #user-role-badge {
        font-size: 12px !important;
        padding: 2px 8px !important;
      }

      /* 5. 齒輪設定圖示與登出按鈕 */
      .header-right .btn-icon svg {
        width: 22px !important;
        height: 22px !important;
      }
      #btn-logout {
        font-size: 14px !important;
        padding: 6px 14px !important;
      }
      /* 🌟 左側人員切換：部門標題固定加大 + 暖琥珀金高對比 */
      .nav-sub-dept-header,
      body.font-md .nav-sub-dept-header,
      body.font-lg .nav-sub-dept-header {
        font-size: 16px !important;
        font-weight: 700 !important;
        color: #fde68a !important;          /* 👈 暖金黃色，與深底及下方人員徹底區隔 */
        padding: 10px 14px !important;
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        line-height: 1.4 !important;
        zoom: 1 !important;
        transition: background 0.15s ease;
      }
  
      /* 滑鼠懸停時微調底色 */
      .nav-sub-dept-header:hover {
        background: rgba(255, 255, 255, 0.05) !important;
      }
  
      /* 包含 🏢 圖示與文字的容器 */
      .nav-sub-dept-header > div {
        display: flex !important;
        align-items: center !important;
        gap: 8px !important;
        color: inherit !important;
      }
  
      /* 🏢 圖示固定 20px */
      .nav-sub-dept-header > div > span:first-child,
      body.font-md .nav-sub-dept-header > div > span:first-child,
      body.font-lg .nav-sub-dept-header > div > span:first-child {
        font-size: 20px !important;
        line-height: 1 !important;
        display: inline-block !important;
        zoom: 1 !important;
      }
  
      /* 部門人數徽章 (搭配金黃風格) */
      .nav-sub-dept-header .dept-count-badge {
        font-size: 12px !important;
        padding: 2px 7px !important;
        border-radius: 10px !important;
        color: #fde68a !important;
        background: rgba(253, 230, 138, 0.15) !important;
        border: 1px solid rgba(253, 230, 138, 0.3) !important;
      }
  
      /* 右側展開箭頭 */
      .nav-sub-dept-header .dept-arrow {
        font-size: 13px !important;
        color: #fcd34d !important;
      }
  
      /* 🌟 底下成員名單：保持清爽亮白灰，與部門形成強烈層次 */
      .nav-sub-dept-members .nav-sub-item {
        color: #cbd5e1 !important;
        font-size: 14px !important;
        padding-left: 36px !important;       /* 增加內縮層次 */
      }
      .nav-sub-dept-members .nav-sub-item:hover {
        color: #ffffff !important;
      }
      /* 🌟 週報專用 Quill：極致緊湊，整體高度維持原 textarea 尺寸 */
    .weekly-quill-wrapper .ql-toolbar.ql-snow {
      padding: 2px 6px !important;
      border-color: #cbd5e1 !important;
      background: #f8fafc !important;
      border-top-left-radius: 6px !important;
      border-top-right-radius: 6px !important;
      line-height: 1 !important;
    }
    .weekly-quill-wrapper .ql-toolbar button {
      width: 22px !important;
      height: 22px !important;
      padding: 2px !important;
    }
    .weekly-quill-wrapper .ql-container.ql-snow {
      border-color: #cbd5e1 !important;
      background: #ffffff !important;
      border-bottom-left-radius: 6px !important;
      border-bottom-right-radius: 6px !important;
      font-size: 13.5px !important;
    }
    .weekly-quill-wrapper .ql-editor {
      min-height: 65px !important;
      max-height: 85px !important;
      padding: 6px 10px !important;
      overflow-y: auto !important;
      line-height: 1.5 !important;
    }
      /* 🌟 「回到個人專案」按鈕：半透明淡藍色底 + 文字維持純白 */
      #nav-sub-list .nav-sub-item.active:first-child {
        background: rgba(59, 130, 246, 0.18) !important; /* 👈 淡藍微透底色 */
        color: #ffffff !important;                      /* 👈 文字維持純白色 */
        border: 1px solid rgba(147, 197, 253, 0.3) !important; /* 👈 柔和淡藍邊框 */
        backdrop-filter: blur(4px) !important;
        font-weight: 700 !important;
      }
  
      /* 滑鼠懸停時微調底色，文字依然維持純白 */
      #nav-sub-list .nav-sub-item.active:first-child:hover {
        background: rgba(59, 130, 246, 0.28) !important;
        color: #ffffff !important;
      }
    }
    /* 🌟 名稱欄上方控制捲軸：50% 半透明，滑鼠移入變清晰 */
    .name-scroll-track {
      opacity: 0.5;
      transition: opacity 0.2s ease;
    }
    .name-scroll-track:hover {
      opacity: 0.85;
    }
    .name-scroll-track::-webkit-scrollbar {
      height: 8px;
    }
    .name-scroll-track::-webkit-scrollbar-track {
      background: rgba(203, 213, 225, 0.35);
      border-radius: 4px;
    }
    .name-scroll-track::-webkit-scrollbar-thumb {
      background: rgba(100, 116, 139, 0.7);
      border-radius: 4px;
    }
    
    /* 🌟 2. 隱藏個別名稱列自身的捲軸線，保持畫面乾淨 */
    .col-sum-name::-webkit-scrollbar,
    .col-name::-webkit-scrollbar {
      display: none;
    }
    /* 🌟 讓右側甘特圖容器填滿整個垂直高度，全區域皆可自由平移捲動 */
    .gantt-right-panel, .gantt-right-panel-summary, .gantt-container {
      min-height: 100%;
      overflow-x: auto !important;
    }
    /* 🌟 解除任務細項與總覽名稱的 ... 截斷，交由平滑裁切框控制 */
    .col-name .name-clip-box,
    .col-sum-name .name-clip-box {
      flex: 1 !important;
      min-width: 0 !important;
      overflow: hidden !important;
      display: flex !important;
      align-items: center !important;
    }
    .col-name .name-slide-text,
    .col-sum-name .name-slide-text {
      display: inline-flex !important;
      align-items: center !important;
      white-space: nowrap !important;
      width: max-content !important;
      max-width: none !important;
      overflow: visible !important;
      text-overflow: clip !important;
    }
    .col-name .name-slide-text span,
    .col-sum-name .name-slide-text span {
      overflow: visible !important;
      text-overflow: clip !important;
      max-width: none !important;
      white-space: nowrap !important;
    }
    /* 🌟 消除週報瀏覽視窗內 Quill 段落的預設上下留白與最小高度 */
    #weekly-detail-content .ql-editor {
      min-height: 0 !important;
      padding: 0 !important;
    }
    #weekly-detail-content .ql-editor p {
      margin: 0 !important;
      padding: 0 !important;
    }
  `;
  document.head.appendChild(style);

  const btnWrapper = document.getElementById('btn-create-wrapper');
  if (btnWrapper && !document.getElementById('project-year-filter')) {
    const currentY = new Date().getFullYear();
    let options = '';
    for (let y = currentY - 3; y <= currentY + 3; y++) {
        options += `<option value="${y}" ${y === currentY ? 'selected' : ''}>${y}年</option>`;
    }
    options += `<option value="all">所有年份</option>`;
    
    // 🌟 外層容器：強制上下直排 (讓搜尋框在年份底下)
    const filterGroup = document.createElement('div');
    filterGroup.id = "project-filter-group";
    filterGroup.style.cssText = "display: flex; flex-direction: column; gap: 4px; margin-right: 10px;";

    // 1. 年份選擇器（維持 180px * 30px 不變，消除文字垂直裁切）
    const sel = document.createElement('select');
    sel.id = "project-year-filter";
    sel.className = "input-control";
    sel.style.cssText = "width: 180px; height: 30px; line-height: 28px; font-size: 13px; font-weight: bold; padding: 0 8px; box-sizing: border-box; display: flex; align-items: center;";
    sel.innerHTML = options;
    sel.onchange = () => {
      if (currentFilter === 'ongoing' || currentFilter === 'delayed') {
        setProjectFilter('all');
      } else {
        renderProjects();
      }
    };

    // 🌟 2. 關鍵字搜尋輸入框 (寬度跟原本一樣 180px)
    const searchInput = document.createElement('input');
    searchInput.type = "text";
    searchInput.id = "project-search-keyword";
    searchInput.className = "input-control";
    searchInput.placeholder = "🔍 搜尋專案或細項名稱...";
    searchInput.style.cssText = "width: 180px; height: 30px; padding: 4px 8px; font-size: 12px; box-sizing: border-box;";
    searchInput.oninput = () => {
      selectedProjectId = 'SUMMARY';
      renderProjects();
    };

    // 裝進垂直容器：上面年份、下面搜尋
    filterGroup.appendChild(sel);
    filterGroup.appendChild(searchInput);

    btnWrapper.insertBefore(filterGroup, btnWrapper.firstChild);
  }
}

initDynamicUI();

// 🌟🌟🌟 Quill 富文本編輯器初始化 (用於「事件紀錄」的原因說明) 🌟🌟🌟
// 🌟🌟🌟 Quill 富文本編輯器初始化 🌟🌟🌟
let adhocQuill;      // 用於「事件紀錄」的原因說明
let approvalQuill;   // 👈 新增：用於「專案簽核說明」

// 🌟 1. 通用工具列（加入文字底色 background）
const toolbarOptions = [
  ['bold', 'underline', 'strike'],
  [{ 'color': [] }, { 'background': [] }],      // 👈 加入文字底色
  [{ 'list': 'ordered'}, { 'list': 'bullet' }],
  [{ 'indent': '-1'}, { 'indent': '+1' }],
  ['clean']
];

// 🌟 2. 週報專用微型工具列（功能精簡，避免佔用垂直高度）
const weeklyToolbarOptions = [
  ['bold', 'underline'],
  [{ 'color': [] }, { 'background': [] }],      // 👈 文字顏色與文字底色
  [{ 'list': 'ordered'}, { 'list': 'bullet' }],
  ['clean']
];

// 用 setTimeout 確保 #adhoc-editor-container 元素已經存在於 DOM 中
setTimeout(() => {
  const editorEl = document.getElementById('adhoc-editor-container');
  if (editorEl) {
    adhocQuill = new Quill('#adhoc-editor-container', {
      modules: { toolbar: toolbarOptions },
      theme: 'snow',
      placeholder: '請填寫事件原因說明 (Enter 換行)'
    });
  }
}, 500);

// 🌟 通用 Email 通知發送函式 (包含 admin 廣播、除錯日誌與錯誤捕獲)
window.sendNotificationEmail = async ({ targetUid = "", targetRole = "", projTitle = "", type = "專案通知", reason = "", senderName = "" }) => {
  try {
    const sender = senderName || currentUserData.name || auth.currentUser?.email?.split('@')[0] || "系統同仁";
    let recipientEmails = [];

    // 1. 若指定角色 (若為最高主管審核，系統管理員 admin 同步接收)
    if (targetRole) {
      recipientEmails = allUsersList
        .filter(u => {
          if (targetRole === 'top_manager') {
            return u.role === 'top_manager' || u.role === 'admin';
          }
          return u.role === targetRole;
        })
        .map(u => u.email || (u.account && u.account.includes('@') ? u.account : ''))
        .filter(email => email !== '');

      // 🌟 保險防呆：若清單尚未載入且當前登入者即為 admin，確保信箱不漏失
      if (recipientEmails.length === 0 && currentUserData.role === 'admin' && auth.currentUser?.email) {
        recipientEmails.push(auth.currentUser.email);
      }
    } 
    // 2. 若指定特定人員 UID
    else if (targetUid) {
      const targetUser = allUsersList.find(u => u.uid === targetUid);
      const userEmail = targetUser?.email || (targetUser?.account && targetUser.account.includes('@') ? targetUser.account : '');
      if (userEmail) {
        recipientEmails.push(userEmail);
      }
    }

    if (recipientEmails.length === 0) {
      console.warn(`[Email 略過] 找不到收件人信箱！條件: targetRole=${targetRole}, targetUid=${targetUid}`);
      return;
    }

    // 去除重複信箱
    recipientEmails = [...new Set(recipientEmails)];
    console.log(`[Email 準備發送] 預計寄送給:`, recipientEmails);

    const gasApiUrl = "https://script.google.com/macros/s/AKfycbwEfdzs0xN2fd4LgG6m5xwAAq3iesxBpYc55IoE6H1WlHPvayMqCQ0H5fIHo7yBbPdS_A/exec";

    for (const email of recipientEmails) {
      fetch(gasApiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          toEmail: email,
          projTitle: projTitle,
          reason: reason || '無特別說明',
          applyUser: sender,
          subject: `${type}：${projTitle}`
        })
      })
      .then(() => console.log(`✅ [Email 請求已送出] 至 ${email}`))
      .catch(e => console.warn(`[Email 發送警告]`, e));
    }
  } catch (err) {
    console.error("[Email Notification Error]", err);
  }
};

// 🌟🌟🌟 新增：專案簽核流程開關與 Quill 初始化控制邏輯 🌟🌟🌟
window.toggleApprovalOptions = (isNeed) => {
  const collabWrapper = document.getElementById("collab-apply-wrapper");
  const reasonSec = document.getElementById("approval-reason-section");
  const chkCollab = document.getElementById("chk-apply-collab");

  if (isNeed) {
    if (collabWrapper) collabWrapper.style.display = "block";
    if (reasonSec) reasonSec.style.display = "block";
    
    // 延遲確保 DOM 渲染出來後再初始化 Quill，避免抓不到容器
    if (!approvalQuill) {
      setTimeout(() => {
        const approvalEl = document.getElementById('approval-quill-container');
        if (approvalEl && !approvalEl.classList.contains('ql-container')) {
          approvalQuill = new Quill('#approval-quill-container', {
            modules: { toolbar: toolbarOptions },
            theme: 'snow',
            placeholder: '請填寫簽核說明或申請協作原因 (Enter 換行)...'
          });
        }
      }, 50);
    }
  } else {
    if (collabWrapper) collabWrapper.style.display = "none";
    if (reasonSec) reasonSec.style.display = "none";
    if (chkCollab) chkCollab.checked = false;
    if (approvalQuill) approvalQuill.root.innerHTML = "";
  }
};

window.toggleCollabApply = (isChecked) => {
  // 保持開關狀態即可
};
// 🌟🌟🌟 Quill 初始化與開關設定結束 🌟🌟🌟

function fixHeaders() {
  const sumHeader = document.querySelector('#project-summary-view .gantt-row-header');
  if (sumHeader) {
     sumHeader.innerHTML = `
       <div class="col-sum-name" style="font-weight:bold; color:var(--primary); display: flex; flex-direction: column; justify-content: center; gap: 4px; overflow: hidden;">
         <span>主專案 / 事件名稱</span>
         <div class="name-scroll-track" data-target="summary" style="width: 100%; overflow-x: auto; height: 12px; display: none;" onscroll="syncNameColumnScroll(this, 'summary')">
           <div class="name-scroll-spacer" style="height: 1px;"></div>
         </div>
       </div>
       <div class="col-sum-date" style="font-size: 13px; color: #64748b; font-weight: normal; line-height: 1.2;">起訖<br>日期</div>
       <div class="col-sum-prog" style="font-size: 13px; color: #64748b; font-weight: normal;">總進度</div>
       <div class="col-sum-owner" style="font-size: 13px; color: #64748b; font-weight: normal;">開案者</div>
     `;
     sumHeader.style.display = "flex";
  }

  const detHeader = document.querySelector('#project-detail-view .gantt-row-header');
  if (detHeader) {
     detHeader.innerHTML = `
       <div class="col-name" style="font-weight:bold; color:var(--primary); display: flex; flex-direction: column; justify-content: center; gap: 4px; overflow: hidden;">
         <span>任務細項排程</span>
         <div class="name-scroll-track" data-target="detail" style="width: 100%; overflow-x: auto; height: 12px; display: none;" onscroll="syncNameColumnScroll(this, 'detail')">
           <div class="name-scroll-spacer" style="height: 1px;"></div>
         </div>
       </div>
       <div class="col-expected-date" style="font-size: 13px; color: #64748b; font-weight: normal; line-height: 1.2;">預計<br>日期</div>
       <div class="col-date" style="font-size: 13px; color: #64748b; font-weight: normal; line-height: 1.2;">預計<br>天數</div>
       <div class="col-prog" style="font-size: 13px; color: #64748b; font-weight: normal;">進度</div>
       <div class="col-act" style="font-size: 13px; color: #64748b; font-weight: normal;">操作</div>
       <div class="col-owner" style="font-size: 13px; color: #64748b; font-weight: normal;">負責人</div>
     `;
     detHeader.style.display = "flex";
  }
}

// 🌟 1. 上方 50% 半透明捲軸：同步平移所有列的名稱文字（不影響浮動按鈕）
window.syncNameColumnScroll = (trackElem, viewType) => {
  const scrollLeft = trackElem.scrollLeft;
  const selector = viewType === 'summary' 
    ? '#gantt-summary-left-body .col-sum-name' 
    : '#gantt-left-body .col-name';
  
  document.querySelectorAll(selector).forEach(cell => {
    const textSpan = cell.querySelector('.name-slide-text');
    const clipBox = cell.querySelector('.name-clip-box');
    if (textSpan && clipBox) {
      const maxOffset = Math.max(0, textSpan.scrollWidth - clipBox.clientWidth);
      const offset = Math.min(scrollLeft, maxOffset);
      cell.dataset.scrollOffset = offset;
      textSpan.style.transform = `translateX(-${offset}px)`;
    }
  });
};

// 🌟 2. 偵測超寬文字顯示上方捲軸 ＋ 綁定「中鍵按下往右移，文字持續往左跑」
window.updateNameScrollbars = () => {
  ['summary', 'detail'].forEach(viewType => {
    const headerSelector = viewType === 'summary' 
      ? '#project-summary-view .gantt-row-header' 
      : '#project-detail-view .gantt-row-header';
    const bodySelector = viewType === 'summary' 
      ? '#gantt-summary-left-body .col-sum-name' 
      : '#gantt-left-body .col-name';

    const header = document.querySelector(headerSelector);
    if (!header) return;
    const track = header.querySelector('.name-scroll-track');
    const spacer = header.querySelector('.name-scroll-spacer');
    if (!track || !spacer) return;

    const cells = Array.from(document.querySelectorAll(bodySelector));
    if (cells.length === 0) {
      track.style.display = 'none';
      return;
    }

    let maxTextWidth = 0;
    let visibleBoxWidth = 0;

    cells.forEach(cell => {
      // 1. 保持 detail 欄位的 overflow: visible，讓懸浮按鈕 (↑ ↓ ✏️ 🗑️) 100% 維持原位不遮字
      if (viewType === 'detail') {
        cell.style.setProperty('overflow', 'visible', 'important');
      }

      // 2. 建立專屬文字裁切視窗 (.name-clip-box)
      let clipBox = cell.querySelector('.name-clip-box');
      let textSpan = cell.querySelector('.name-slide-text');

      if (!clipBox) {
        // 抓取內部所有文字節點與 span（排除懸浮按鈕 div 與箭頭/加號）
        const textElements = Array.from(cell.children).filter(el => 
          el.tagName === 'SPAN' && 
          !el.style.marginLeft?.includes('auto') &&
          !el.innerText.includes('▶') &&
          !el.innerText.includes('▼')
        );

        if (textElements.length > 0) {
          clipBox = document.createElement('div');
          clipBox.className = 'name-clip-box';
          clipBox.style.cssText = 'flex: 1; min-width: 0; overflow: hidden; display: flex; align-items: center; position: relative;';

          textSpan = document.createElement('span');
          textSpan.className = 'name-slide-text';
          textSpan.style.cssText = 'display: inline-flex; align-items: center; white-space: nowrap; width: max-content; flex-shrink: 0; will-change: transform;';

          cell.insertBefore(clipBox, textElements[0]);
          textElements.forEach(el => {
            el.style.setProperty('overflow', 'visible', 'important');
            el.style.setProperty('text-overflow', 'clip', 'important');
            textSpan.appendChild(el);
          });
          clipBox.appendChild(textSpan);
        }
      }

      if (clipBox && textSpan) {
        // 使用 scrollWidth 取得不受裁切影響的真實文字總寬度
        const curBoxW = clipBox.getBoundingClientRect().width || cell.getBoundingClientRect().width || 220;
        const curTextW = textSpan.scrollWidth;
        if (curBoxW > visibleBoxWidth) visibleBoxWidth = curBoxW;
        if (curTextW > maxTextWidth) maxTextWidth = curTextW;
      }

      // 3. 綁定「中鍵搖桿式平移」：中鍵按下後，滑鼠往右移 -> 文字往左跑（露出右側文字）
      if (!cell.dataset.middleJoystickBound) {
        cell.dataset.middleJoystickBound = 'true';
        let isAutoScrolling = false;
        let originX = 0;
        let currentDeltaX = 0;
        let rafId = null;

        const stepScroll = () => {
          if (!isAutoScrolling) return;
          const tSpan = cell.querySelector('.name-slide-text');
          const cBox = cell.querySelector('.name-clip-box');
          if (tSpan && cBox) {
            const maxOffset = Math.max(0, tSpan.scrollWidth - cBox.clientWidth);
            if (Math.abs(currentDeltaX) > 6 && maxOffset > 0) {
              const speed = (currentDeltaX - Math.sign(currentDeltaX) * 6) * 0.18;
              let curOffset = parseFloat(cell.dataset.scrollOffset || '0');
              curOffset = Math.max(0, Math.min(maxOffset, curOffset + speed));
              cell.dataset.scrollOffset = curOffset;
              tSpan.style.transform = `translateX(-${curOffset}px)`;
            }
          }
          rafId = requestAnimationFrame(stepScroll);
        };

        const stopAutoScroll = () => {
          if (!isAutoScrolling) return;
          isAutoScrolling = false;
          if (rafId) cancelAnimationFrame(rafId);
          document.body.style.cursor = '';
          window.removeEventListener('mousemove', onMouseMove);
          window.removeEventListener('mouseup', onMouseUp);
        };

        const onMouseMove = (e) => {
          if (!isAutoScrolling) return;
          currentDeltaX = e.clientX - originX;
        };

        const onMouseUp = (e) => {
          if (e.button === 1) stopAutoScroll();
        };

        cell.addEventListener('mousedown', (e) => {
          if (e.button === 1) {
            e.preventDefault();
            e.stopPropagation();
            isAutoScrolling = true;
            originX = e.clientX;
            currentDeltaX = 0;
            document.body.style.cursor = 'ew-resize';

            window.addEventListener('mousemove', onMouseMove);
            window.addEventListener('mouseup', onMouseUp);
            rafId = requestAnimationFrame(stepScroll);
          }
        }, true);

        cell.addEventListener('auxclick', (e) => {
          if (e.button === 1) {
            e.preventDefault();
            e.stopPropagation();
          }
        }, true);
      }
    });

    // 4. 顯示上方 50% 半透明捲軸
    if (maxTextWidth > visibleBoxWidth + 2 && visibleBoxWidth > 0) {
      spacer.style.width = (visibleBoxWidth + (maxTextWidth - visibleBoxWidth)) + 'px';
      track.style.display = 'block';
    } else {
      track.style.display = 'none';
      track.scrollLeft = 0;
    }
  });

  // 5. 同步啟用右側甘特圖「全區域」中鍵平移
  window.enableGanttMiddleScroll();
};
// 🌟 啟用右側甘特圖「全區域」中鍵搖桿平移（不再侷限於年月上方）
window.enableGanttMiddleScroll = () => {
  ['#gantt-chart-summary-container', '#gantt-chart-container'].forEach(selector => {
    const wrapper = document.querySelector(selector);
    if (!wrapper || wrapper.dataset.ganttMiddleBound) return;
    wrapper.dataset.ganttMiddleBound = 'true';

    let isGanttScrolling = false;
    let originX = 0;
    let currentDeltaX = 0;
    let rafId = null;

    const getScrollTarget = () => wrapper.querySelector('.gantt-container') || wrapper;

    const stepGantt = () => {
      if (!isGanttScrolling) return;
      const target = getScrollTarget();
      if (target && Math.abs(currentDeltaX) > 6) {
        const speed = (currentDeltaX - Math.sign(currentDeltaX) * 6) * 0.25;
        target.scrollLeft += speed;
        if (target !== wrapper) wrapper.scrollLeft += speed;
      }
      rafId = requestAnimationFrame(stepGantt);
    };

    const stopGanttScroll = () => {
      if (!isGanttScrolling) return;
      isGanttScrolling = false;
      if (rafId) cancelAnimationFrame(rafId);
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onGanttMove);
      window.removeEventListener('mouseup', onGanttUp);
    };

    const onGanttMove = (e) => {
      if (!isGanttScrolling) return;
      currentDeltaX = e.clientX - originX;
    };

    const onGanttUp = (e) => {
      if (e.button === 1) stopGanttScroll();
    };

    wrapper.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        isGanttScrolling = true;
        originX = e.clientX;
        currentDeltaX = 0;
        document.body.style.cursor = 'ew-resize';

        window.addEventListener('mousemove', onGanttMove);
        window.addEventListener('mouseup', onGanttUp);
        rafId = requestAnimationFrame(stepGantt);
      }
    }, true);

    wrapper.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  });
};

window.injectFontSizeUI = () => {
  if (document.getElementById('font-size-control-container')) return;
  const userNameEl = document.getElementById('user-display-name');
  const avatarEl = document.getElementById('user-avatar');
  if (!userNameEl) return;
  
  const div = document.createElement('div');
  div.id = 'font-size-control-container';
  div.className = 'hide-on-mobile';
  div.style.cssText = "display:flex; align-items:center; gap:4px; margin-right: 12px; background: #e0e7ff; padding: 4px 8px; border-radius: 6px; border: 1px solid #c7d2fe; height: 32px;";
  div.innerHTML = `
    <span style="font-size:12px; font-weight:bold; color:#3730a3; margin-right:4px;">字體</span>
    <button id="btn-font-sm" class="action-btn font-btn active" style="padding:2px 8px; font-size:12px; border-color:#a5b4fc;" onclick="setGlobalFontSize('sm')">小</button>
    <button id="btn-font-md" class="action-btn font-btn" style="padding:2px 8px; font-size:12px; border-color:#a5b4fc;" onclick="setGlobalFontSize('md')">中</button>
    <button id="btn-font-lg" class="action-btn font-btn" style="padding:2px 8px; font-size:12px; border-color:#a5b4fc;" onclick="setGlobalFontSize('lg')">大</button>
  `;
  
  if (avatarEl && avatarEl.parentNode) {
     avatarEl.parentNode.style.display = 'flex';
     avatarEl.parentNode.style.alignItems = 'center';
     avatarEl.parentNode.insertBefore(div, avatarEl);
  } else {
     userNameEl.parentNode.style.display = 'flex';
     userNameEl.parentNode.style.alignItems = 'center';
     userNameEl.parentNode.insertBefore(div, userNameEl);
  }
  const savedSize = localStorage.getItem('desktop-font-size') || 'sm';
  window.setGlobalFontSize(savedSize);
};

window.setGlobalFontSize = (size) => {
  document.body.classList.remove('font-md', 'font-lg');
  document.querySelectorAll('.font-btn').forEach(btn => btn.classList.remove('active'));
  
  if (size === 'md') {
    document.body.classList.add('font-md');
    document.getElementById('btn-font-md')?.classList.add('active');
  } else if (size === 'lg') {
    document.body.classList.add('font-lg');
    document.getElementById('btn-font-lg')?.classList.add('active');
  } else {
    document.getElementById('btn-font-sm')?.classList.add('active');
    size = 'sm';
  }
  localStorage.setItem('desktop-font-size', size);
};

function initTemplateUI() {
  let container = document.getElementById('template-selector-container');
  const taskContainer = document.getElementById("task-list-container");
  
  if (!container && taskContainer) {
    container = document.createElement("div");
    container.id = "template-selector-container";
    container.style.cssText = "margin: 15px 0; padding: 15px; background: #eef2ff; border: 2px dashed #818cf8; border-radius: 8px;";
    taskContainer.parentNode.insertBefore(container, taskContainer);
  }
  if (container) {
    renderTemplateUI();
    if (!window.hasInitTemplateSnapshot && auth.currentUser) {
      window.hasInitTemplateSnapshot = true;
      try {
        onSnapshot(doc(db, "user_templates", auth.currentUser.uid), (docSnap) => {
          if(docSnap.exists()) {
            projectTemplates = docSnap.data().templates || projectTemplates;
          }
          renderTemplateUI(); 
        });
      } catch (e) {
        console.warn("模板讀取錯誤:", e);
      }
    }
  }
}

window.renderTemplateUI = () => {
  const container = document.getElementById("template-selector-container");
  if(!container) return;
  
  let html = `<div style="font-size:14px; font-weight:bold; margin-bottom:10px; color:#312e81;">⭐ 專案模板快速套用 (帶入會清除下方草稿)</div>`;
  html += `<div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">`;
  
  projectTemplates.forEach((tpl, i) => {
      html += `
      <div style="display:flex; align-items:center; gap:6px; border:1px solid #c7d2fe; padding:6px 10px; border-radius:6px; background:#fff; cursor:pointer;" onclick="document.getElementById('tpl_${i}').checked = true;">
          <input type="radio" name="selected_template" value="${i}" id="tpl_${i}" style="cursor:pointer; transform:scale(1.1); margin:0;">
          <label for="tpl_${i}" style="cursor:pointer; margin:0; font-size:13px; font-weight:700; color:#3730a3;">${tpl.name}</label>
          <button type="button" class="action-btn" style="padding:2px 6px; font-size:11px; background:#f1f5f9; color:#475569; border-color:#cbd5e1; margin-left:2px;" onclick="event.stopPropagation(); openTemplateEditor(${i})">✏️</button>
      </div>`;
  });
  
  html += `
      <div style="width:2px; height:24px; background:#94a3b8; margin:0 8px; border-radius:2px;"></div>
      <div style="display:flex; gap:12px; align-items:center; background:#fff; padding:6px 12px; border-radius:6px; border:1px solid #e2e8f0;">
          <label style="cursor:pointer; font-size:13px; font-weight:bold; color:#0f172a; margin:0; display:flex; align-items:center;">
              <input type="radio" name="template_mode" value="sequential" checked style="margin-right:4px; margin-bottom:0;"> 接續時間
          </label>
          <label style="cursor:pointer; font-size:13px; font-weight:bold; color:#0f172a; margin:0; display:flex; align-items:center;">
              <input type="radio" name="template_mode" value="free" style="margin-right:4px; margin-bottom:0;"> 自由時間
          </label>
          <button type="button" class="action-btn" style="background:#4f46e5; color:#fff; border:none; margin-left:4px; font-weight:bold; padding:4px 12px;" onclick="applySelectedTemplate()">✅ 帶入模板</button>
      </div>
  </div>`;
  
  container.innerHTML = html;
};

window.applySelectedTemplate = () => {
  const checked = document.querySelector('input[name="selected_template"]:checked');
  if(!checked) return alert("請先選擇一個模板！");
  
  if(!confirm("⚠️ 確定要帶入此模板嗎？\n注意：這將會清除您目前在下方輸入的所有草稿細項！")) return;

  const mode = document.querySelector('input[name="template_mode"]:checked').value;
  const tpl = projectTemplates[checked.value];

  const container = document.getElementById("task-list-container");
  container.innerHTML = ""; 
  container.dataset.cascadeMode = mode;

  if(!tpl.tasks || tpl.tasks.length === 0) {
      addTaskRow();
      return alert("套用成功，但此模板目前沒有預設的細項喔！");
  }

  // 🌟 解析讀取：區分一般任務與子專案
  tpl.tasks.forEach(t => {
      if (!t.type || t.type === 'task') {
          const div = document.createElement('div'); 
          div.className = "form-row task-row"; 
          div.style.marginBottom = "8px";
          let days = mode === 'free' ? 1 : (t.days || 1);

          div.innerHTML = `
              <div class="form-group" style="margin:0; flex:3;"><input type="text" class="input-control task-name" placeholder="細項名稱" value="${t.name}"></div>
              <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-start" value="" onchange="onTaskStartChange(this, null)"></div>
              <div class="form-group" style="margin:0; width:65px; flex-shrink:0;"><input type="number" min="1" class="input-control task-days" value="${days}" placeholder="天數" title="工作天數" oninput="onTaskDaysChange(this, null, null)"></div>
              <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-end" value="" onchange="onTaskEndChange(this, null, null)"></div>
              <div style="display:flex; gap:4px; margin:0; flex-shrink:0;">
                <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, -1)" title="上移">↑</button>
                <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, 1)" title="下移">↓</button>
                <button type="button" class="action-btn danger" onclick="this.closest('.task-row').remove()" style="padding:8px 10px;">X</button>
              </div>
          `;
          container.appendChild(div);
      } else if (t.type === 'subproject') {
          window.addSubProjectRow(t.name, t.assigneeId, t.subTasks, mode);
      }
  });
};

window.switchNav = (tabId, title, elem) => {
  document.querySelectorAll('.tab-pane').forEach(el => el.style.display = 'none');
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
  document.getElementById(tabId).style.display = 'block';
  if (elem) elem.classList.add('active');
  document.getElementById('current-title').innerText = title;
  
  if (tabId === 'tab-projects') window.triggerProjectsUpdate();
  if (tabId === 'tab-weekly') {
    if (allWeeklyData.length === 0) loadWeeklyReports();
    initWeeklyDateAndLeave(); 
    if (window.checkWeeklyDraftStatus) window.checkWeeklyDraftStatus();
    
    // 🌟 新增這兩行：切換到週報分頁時，立刻重新整理專案與事件選單
    if (typeof refreshAllWeeklyProjSelects === 'function') refreshAllWeeklyProjSelects();
    if (typeof window.refreshAllWeeklyTaskSelects === 'function') window.refreshAllWeeklyTaskSelects();
  }
  if (tabId === 'tab-adhoc') {
    if (window.checkAdHocDraftStatus) window.checkAdHocDraftStatus(); // 🌟 切換到事件紀錄時更新按鈕顯示
  }
  if (tabId === 'tab-calendar') {
    if (myCalendarTodos.length === 0 && auth.currentUser) loadMyCalendarTodos(auth.currentUser.uid);
    initCalendarSelectors();
    renderCalendar();
  }
  if (tabId === 'tab-notifications') {
    if (window.renderNotifications) window.renderNotifications();
  }

  // 🌟 點到組織管理時，若尚未注入則自動掛載
  if (tabId === 'tab-org-manage' || tabId === 'tab-org') {
    if (currentUserData.role === 'admin' && window.injectDeptManageUI) {
      window.injectDeptManageUI();
    }
  }
};
document.getElementById("btn-toggle-edit-mode").addEventListener("click", () => {
  isEditMode = !isEditMode;
  const btn = document.getElementById("btn-toggle-edit-mode");
  if (isEditMode) {
    btn.innerHTML = "❌ 關閉編輯模式"; 
    btn.style.background = "var(--warning-bg)";
  } else {
    btn.innerHTML = "✏️ 開啟編輯模式"; 
    btn.style.background = "transparent";
  }
  renderProjects(); 
  renderAdHocEvents(); 
  renderWeeklyReports();
});

function checkEditModeVisibility() {
  const btn = document.getElementById("btn-toggle-edit-mode");
  if (!btn) return;
  let shouldShow = (currentUserData.role === 'admin' || currentUserData.canEdit === true);
  if (!shouldShow && isEditMode) {
    isEditMode = false;
    btn.innerHTML = "✏️ 開啟編輯模式";
    btn.style.background = "transparent";
  }
  btn.style.display = shouldShow ? "inline-block" : "none";
}

document.getElementById('btn-toggle-create').addEventListener('click', () => {
  const form = document.getElementById('create-project-section');
  const isHidden = form.style.display === 'none';
  form.style.display = isHidden ? 'block' : 'none';

  if (isHidden) {
    document.getElementById("proj-name").value = "";
    document.getElementById("proj-color").value = "bar-primary";
    renderCollabCheckboxes([]);
    initTemplateUI();
    document.getElementById("task-list-container").innerHTML = "";
    document.getElementById("task-list-container").dataset.cascadeMode = ""; 
    addTaskRow();
    window.checkDraftStatus(); // 🌟 檢查是否有草稿並顯示載入按鈕
  }
});

window.renderCollabCheckboxes = function(selectedDepts = null) {
  const container = document.getElementById("collab-departments-checkboxes");
  if (!container) return;

  // 檢查當前畫面上是否已經有被勾選的部門，避免更新時被洗掉
  let checkedDepts = selectedDepts;
  if (!Array.isArray(checkedDepts)) {
    const currentChecked = container.querySelectorAll('input[name="collab_dept"]:checked');
    checkedDepts = Array.from(currentChecked).map(cb => cb.value);
  }

  container.innerHTML = "";
  departmentList.forEach(dept => {
    const isChecked = checkedDepts.includes(dept) ? "checked" : "";
    container.innerHTML += `
      <label style="display:flex; align-items:center; gap:6px; cursor:pointer; font-size:13px; margin-bottom:2px; user-select:none;">
        <input type="checkbox" name="collab_dept" value="${dept}" ${isChecked}> <span>${dept}</span>
      </label>
    `;
  });
};

window.toggleSubMenu = () => {
  const wrapper = document.getElementById('nav-sub-wrapper');
  const list = document.getElementById('nav-sub-list');
  const isOpen = wrapper.classList.toggle('nav-menu-open');
  if (window.innerWidth <= 850) {
    if (isOpen) {
      document.body.appendChild(list); 
      list.classList.add('mobile-fixed-dropdown'); 
    } else {
      wrapper.appendChild(list); 
      list.classList.remove('mobile-fixed-dropdown'); 
    }
  }
};

function getWorkingDays(startDate, endDate) {
  let count = 0; 
  let curDate = new Date(startDate); 
  let end = new Date(endDate);
  curDate.setHours(0,0,0,0); 
  end.setHours(0,0,0,0);
  while (curDate <= end) {
    if (!isHolidayOrWeekend(curDate)) count++;
    curDate.setDate(curDate.getDate() + 1);
  }
  return Math.max(1, count);
}

function calculateEndDateByDays(startDateStr, days) {
  if (!startDateStr || isNaN(days) || days < 1) return startDateStr;
  let curDate = new Date(startDateStr);
  let added = 1;
  while (added < days) {
    curDate.setDate(curDate.getDate() + 1);
    if (!isHolidayOrWeekend(curDate)) added++;
  }
  return formatDateSafe(curDate);
}

function formatDateSafe(dateObj) { 
  const y = dateObj.getFullYear(); 
  const m = String(dateObj.getMonth() + 1).padStart(2, '0'); 
  const d = String(dateObj.getDate()).padStart(2, '0'); 
  return `${y}-${m}-${d}`; 
}

function scrollToTodayMinus2Days(ganttInst, containerSelector) {
  const wrapper = document.querySelector(containerSelector);
  if (!wrapper) return;
  [80, 200, 400].forEach(delay => {
    setTimeout(() => {
      const scrollElement = wrapper.querySelector('.gantt-container') || wrapper;
      const svg = wrapper.querySelector('.gantt');
      if (!scrollElement || !svg) return;
      let todayIndex = -1;
      const today = new Date();
      today.setHours(0,0,0,0);

      if (ganttInst && ganttInst.dates) {
        ganttInst.dates.forEach((d, idx) => {
          const checkD = new Date(d);
          checkD.setHours(0,0,0,0);
          if (checkD.getTime() === today.getTime() && todayIndex === -1) todayIndex = idx;
        });
      }

      let colWidth = (ganttInst && ganttInst.options && ganttInst.options.column_width) ? ganttInst.options.column_width : 38;
      const firstTick = svg.querySelector('.tick');
      if (firstTick) {
        const w = parseFloat(firstTick.getAttribute('width'));
        if (!isNaN(w) && w > 0) colWidth = w;
      }

      let targetScrollLeft = 0;
      if (todayIndex !== -1) {
        targetScrollLeft = Math.max(0, (todayIndex - 2) * colWidth);
      } else {
        const todayHighlight = svg.querySelector('.today-highlight') || svg.querySelector('.current-date-highlight');
        if (todayHighlight) {
          const x = parseFloat(todayHighlight.getAttribute('x'));
          if (!isNaN(x)) targetScrollLeft = Math.max(0, x - (colWidth * 2));
        }
      }
      scrollElement.scrollLeft = targetScrollLeft;
      if (scrollElement !== wrapper) wrapper.scrollLeft = targetScrollLeft;
    }, delay);
  });
}

function patchGanttVisuals(ganttInst, containerSelector, currentProjData = null) {
  if (!ganttInst || !ganttInst.dates || ganttInst.dates.length === 0) return;
  const wrapper = document.querySelector(containerSelector);
  if (!wrapper) return;
  const svg = wrapper.querySelector('.gantt');
  if (!svg) return;

  const lowerTexts = Array.from(svg.querySelectorAll('.lower-text'));
  const dayTicks = Array.from(svg.querySelectorAll('.tick')).filter(t => !t.classList.contains('thick'));

  ganttInst.dates.forEach((date, i) => {
    if (i < lowerTexts.length) {
      const dStr = String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
      const isWeekend = date.getDay() === 0 || date.getDay() === 6;
      const isHoliday = !!taiwanHolidayMap[dStr];

      if (isWeekend || isHoliday) {
        lowerTexts[i].style.fill = '#ef4444'; 
        lowerTexts[i].style.fontWeight = 'bold';
        if (i < dayTicks.length) dayTicks[i].style.fill = 'rgba(239, 68, 68, 0.08)';
      }
    }
  });

  const scrollElement = wrapper.querySelector('.gantt-container') || wrapper;
  const upperTexts = Array.from(svg.querySelectorAll('.upper-text'));
  const colWidth = (ganttInst.options && ganttInst.options.column_width) ? ganttInst.options.column_width : 38;

  if (currentProjData && currentProjData.pauseHistory) {
    const firstDateMs = ganttInst.dates[0].getTime();
    function getDateX(dateString, isEnd = false) {
        let d = new Date(dateString.replace(/-/g, '/'));
        if (isEnd) d.setHours(23, 59, 59, 999);
        else d.setHours(0, 0, 0, 0);
        return ((d.getTime() - firstDateMs) / (1000 * 60 * 60 * 24)) * colWidth;
    }

    currentProjData.pauseHistory.forEach(pause => {
      const pStart = pause.start; 
      const pEnd = pause.end || getTodayStr();
      let startX = getDateX(pStart, false);
      let endX = getDateX(pEnd, true);
      let lineWidth = endX - startX;
      if (lineWidth < 4) lineWidth = 4;

      const barWrappers = svg.querySelectorAll('.bar-wrapper');
      barWrappers.forEach(barWrapper => {
        const taskId = barWrapper.getAttribute('data-id'); 
        if (!taskId || !taskId.startsWith('t_')) return;
        
        const taskIndex = parseInt(taskId.replace('t_', ''));
        const rawTask = currentProjData.tasks[taskIndex]; 
        if (!rawTask) return;

        if (rawTask.start <= pStart && rawTask.end >= pStart) {
          const barRect = barWrapper.querySelector('.bar');
          if (barRect) {
            const barY = parseFloat(barRect.getAttribute('y') || 0);
            const barHeight = parseFloat(barRect.getAttribute('height') || 0);
            const redLine = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            redLine.setAttribute('x', startX);
            redLine.setAttribute('y', barY + barHeight / 2 - 6); 
            redLine.setAttribute('width', lineWidth);
            redLine.setAttribute('height', 10); 
            redLine.setAttribute('fill', '#dc2626'); 
            redLine.setAttribute('rx', '4');
            redLine.style.pointerEvents = 'none'; 
            barWrapper.appendChild(redLine);
          }
        }
      });
    });
  }

  const updateStickyMonthHeader = () => {
    const currentScrollLeft = scrollElement.scrollLeft;
    const currentDayIndex = Math.min(
      ganttInst.dates.length - 1,
      Math.max(0, Math.floor(currentScrollLeft / colWidth))
    );

    const visibleDate = ganttInst.dates[currentDayIndex];
    if (!visibleDate || upperTexts.length === 0) return;

    const yyyy = visibleDate.getFullYear();
    const mm = visibleDate.getMonth() + 1;
    const currentHeaderStr = `${yyyy}年 ${mm}月`;

    upperTexts.forEach((el, idx) => {
      if (idx === 0) {
        el.textContent = currentHeaderStr;
        el.setAttribute('x', currentScrollLeft + 16);
        el.setAttribute('text-anchor', 'start');
        el.style.textAnchor = 'start';
        el.style.fontWeight = '700';
        el.style.fill = 'var(--primary)';
        el.style.display = 'block';
      } else {
        const origX = parseFloat(el.getAttribute('data-orig-x') || el.getAttribute('x'));
        if (!el.getAttribute('data-orig-x')) el.setAttribute('data-orig-x', origX);
        if (origX < currentScrollLeft + 120) el.style.display = 'none';
        else el.style.display = 'block';
      }
    });
  };

  scrollElement.removeEventListener('scroll', scrollElement._ganttScrollHandler);
  scrollElement._ganttScrollHandler = updateStickyMonthHeader;
  scrollElement.addEventListener('scroll', updateStickyMonthHeader);
  updateStickyMonthHeader();
  scrollToTodayMinus2Days(ganttInst, containerSelector);
}

onAuthStateChanged(auth, async (user) => {
  if (user) {
    document.getElementById("auth-section").style.display = "none";
    document.getElementById("app-section").style.display = "flex";
    viewingUserId = user.uid;

    try {
      const userDoc = await getDoc(doc(db, "users", user.uid));
      if (userDoc.exists()) {
        currentUserData = userDoc.data();
        if (!currentUserData.email && user.email) {
            currentUserData.email = user.email;
            await updateDoc(doc(db, "users", user.uid), { email: user.email });
        }
      } else {
        currentUserData = { name: user.email.split('@')[0], email: user.email, dept: "設計部", role: "admin", canEdit: false };
        await setDoc(doc(db, "users", user.uid), currentUserData, { merge: true });
      }
    } catch (e) { 
      currentUserData = { name: user.email.split('@')[0], email: user.email, dept: "設計部", role: "admin", canEdit: false }; 
    }
    
    const displayName = currentUserData.name || user.email.split('@')[0];
    document.getElementById("user-display-name").innerText = displayName;
    document.getElementById("user-avatar").innerText = displayName.charAt(0).toUpperCase();
    document.getElementById("user-role-badge").innerText = roleNames[currentUserData.role] || (currentUserData.role || "STAFF").toUpperCase();

    if (currentUserData.role === "admin") {
      document.getElementById("nav-org-manage").style.display = "flex"; 
      document.getElementById("nav-divider-org").style.display = "block"; 
    } else {
      document.getElementById("nav-org-manage").style.display = "none"; 
      document.getElementById("nav-divider-org").style.display = "none";
    }

    const navApp = document.getElementById("nav-approvals");
    if (navApp) {
      navApp.style.display = "none";
    }
    
    if (currentUserData.role !== 'staff') { 
      document.getElementById('nav-sub-wrapper').style.display = 'block'; 
      loadSidebarSubordinates(); 
    } else {
      document.getElementById('nav-sub-wrapper').style.display = 'none';
    }
    window.initNotificationsUI();
    loadOrgUsers();
    initWeeklyDateAndLeave(); 
    addTaskRow(); 
    addWeeklyRow(); 
    loadProjects(); 
    loadOrgUsers();
    loadAdHocEvents();
    initTemplateUI();
    window.injectFontSizeUI();
    if (typeof window.initManualModalUI === 'function') window.initManualModalUI();
    window.triggerProjectsUpdate();
    if (window.renderNotifications) window.renderNotifications();

    // 🌟 新增這兩行：登入後立刻檢查週報與事件紀錄是否有草稿
    if (window.checkWeeklyDraftStatus) window.checkWeeklyDraftStatus();
    if (window.checkAdHocDraftStatus) window.checkAdHocDraftStatus();

    initDepartmentsListener();
    if (currentUserData.role === 'admin' && window.injectDeptManageUI) {
      window.injectDeptManageUI();
    }
    // 🌟 加入這行：登入後立刻將最新部門名單填入開案表單的核取方塊
    if (window.renderCollabCheckboxes) {
      window.renderCollabCheckboxes([]);
    }
  } else {
    document.getElementById("auth-section").style.display = "flex"; 
    document.getElementById("app-section").style.display = "none";
  }
});

function loadSidebarSubordinates() {
  const rolePriority = { admin: 1, top_manager: 2, senior_manager: 3, manager: 4, assistant_manager: 5, staff: 6 };
  
  onSnapshot(collection(db, "users"), (snapshot) => {
    const list = document.getElementById("nav-sub-list");
    if (!list) return;

    // 1. 最頂部固定維持「回到個人專案」
    list.innerHTML = `<li class="nav-sub-item active" id="sub-li-${auth.currentUser.uid}" onclick="switchViewingUser('${auth.currentUser.uid}', '自己 (回到個人專案)')">回到個人專案</li>`;
    
    const visibleUsers = [];
    const myUid = auth.currentUser.uid;
    const myRole = currentUserData.role; 
    const myDept = currentUserData.dept || "設計部";

    // 🌟 修正：先清空名單陣列，再重新塞入
    allUsersList = [];   
    snapshot.forEach(docSnap => allUsersList.push({ uid: docSnap.id, ...docSnap.data() }));

    const isSubordinate = (bossUid, targetUid) => {
      let current = allUsersList.find(u => u.uid === targetUid);
      let depth = 0;
      while (current && current.supervisorId && depth < 10) {
        if (current.supervisorId === bossUid) return true;
        current = allUsersList.find(u => u.uid === current.supervisorId);
        depth++;
      }
      return false;
    };

    // 2. 依照管理權限過濾可見同仁名單
    allUsersList.forEach(u => {
      if (u.uid === myUid) return;
      const targetRole = u.role; 
      const targetDept = u.dept || "設計部";
      let canView = false;
      if (myRole === 'admin' || myRole === 'top_manager' || myRole === 'senior_manager') canView = true;
      else if (myRole === 'manager') {
        if (targetDept === myDept && (targetRole === 'assistant_manager' || targetRole === 'staff')) canView = true;
      }
      else if (myRole === 'assistant_manager') {
        if (targetDept === myDept && targetRole === 'staff') canView = true;
      }
      if (canView || isSubordinate(myUid, u.uid)) visibleUsers.push(u);
    });

    // 3. 🌟 遍歷全體部門，動態合併「系統設定部門」與「可見人員實際所屬部門」
    const allActiveDepts = Array.from(new Set([
      ...departmentList,
      ...visibleUsers.map(u => u.dept || "設計部")
    ]));

    allActiveDepts.forEach((dept, dIdx) => {
      // 抓出屬於該部門的成員
      const deptMembers = visibleUsers.filter(u => (u.dept || "設計部") === dept);
      
      const isGlobalAdminOrTop = (myRole === 'admin' || myRole === 'top_manager' || myRole === 'senior_manager');
      if (!isGlobalAdminOrTop && deptMembers.length === 0) {
        return; 
      }

      // 排序同仁職級
      deptMembers.sort((a, b) => (rolePriority[a.role] || 99) - (rolePriority[b.role] || 99));

      const deptGroupId = `dept-group-${dIdx}`;
      const isViewingMemberInDept = deptMembers.some(m => m.uid === viewingUserId);
      const isExpanded = isViewingMemberInDept;

      // 🌟 印出部門標題列
      list.innerHTML += `
        <li class="nav-sub-dept-header ${isExpanded ? 'open' : ''}" onclick="toggleDeptSubList('${deptGroupId}', this)">
          <div style="display:flex; align-items:center; gap:8px;">
            <span>🏢</span><span>${dept}</span><span class="dept-count-badge">${deptMembers.length}</span>
          </div>
          <span class="dept-arrow">▶</span>
        </li>
      `;

      // 🌟 印出內部成員折疊容器
      let membersHtml = `<div class="nav-sub-dept-members" id="${deptGroupId}" style="display:${isExpanded ? 'flex' : 'none'};">`;
      
      if (deptMembers.length > 0) {
        deptMembers.forEach(u => {
          const isActive = (viewingUserId === u.uid) ? 'active' : '';
          membersHtml += `
            <li class="nav-sub-item ${isActive}" id="sub-li-${u.uid}" onclick="switchViewingUser('${u.uid}', '${u.name}')">
              ${u.name || '未命名'} <small style="color:#94a3b8; font-size:11px; margin-left:4px;">(${roleNames[u.role] || '人員'})</small>
            </li>
          `;
        });
      } else {
        membersHtml += `
          <li class="nav-sub-item" style="color:#64748b; font-size:12px; cursor:default; padding-left:36px; user-select:none;">
            (尚無指派人員)
          </li>
        `;
      }
      
      membersHtml += `</div>`;
      list.innerHTML += membersHtml;
    });

    renderProjects();
  });
}

window.toggleDeptSubList = (groupId, headerElem) => {
  const container = document.getElementById(groupId);
  if (!container) return;
  const isHidden = container.style.display === 'none';
  container.style.display = isHidden ? 'flex' : 'none';
  headerElem.classList.toggle('open', isHidden);
};

window.switchViewingUser = (uid, name) => {
    viewingUserId = uid;
    document.querySelectorAll('.nav-sub-item').forEach(el => el.classList.remove('active'));
    const targetLi = document.getElementById(`sub-li-${uid}`);
    if (targetLi) targetLi.classList.add('active');

    const isSelf = viewingUserId === auth.currentUser.uid;
    document.getElementById('viewing-user-name').innerText = isSelf ? '' : `[ 正在檢視：${name} ]`;
    document.getElementById('btn-create-wrapper').style.display = isSelf ? 'flex' : 'none';
    document.getElementById('create-project-section').style.display = 'none';
    document.getElementById('adhoc-form-panel').style.display = isSelf ? 'block' : 'none';
    document.getElementById('weekly-form-panel').style.display = isSelf ? 'block' : 'none';

    // 🌟 關鍵修復：切換人員時，重置專案 ID 為總覽，並將分類強制切回預設的「未完成 (ongoing)」
    selectedProjectId = 'SUMMARY'; 
    currentFilter = 'ongoing';
    document.querySelectorAll('.kpi-card').forEach(el => el.classList.remove('active'));
    const defaultKpiBtn = document.getElementById('filter-ongoing');
    if (defaultKpiBtn) defaultKpiBtn.classList.add('active');

    isEditMode = false;
    const editBtn = document.getElementById("btn-toggle-edit-mode");
    if(editBtn) {
       editBtn.innerHTML = "✏️ 開啟編輯模式";
       editBtn.style.background = "transparent";
    }

    const activePane = Array.from(document.querySelectorAll('.tab-pane')).find(el => el.style.display === 'block');
    const activeTabId = activePane ? activePane.id : 'tab-projects';

    if (activeTabId !== 'tab-projects' && activeTabId !== 'tab-adhoc' && activeTabId !== 'tab-weekly') {
        document.querySelectorAll('.tab-pane').forEach(el => el.style.display = 'none');
        document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
        const projPane = document.getElementById('tab-projects');
        if (projPane) projPane.style.display = 'block';
        const projectNavElem = document.querySelector('li[onclick*="tab-projects"]') || document.querySelector('.nav-item');
        if (projectNavElem) projectNavElem.classList.add('active');
        const titleEl = document.getElementById('current-title');
        if (titleEl) titleEl.innerText = '專案進度';
    }

    renderProjects(); 
    renderAdHocEvents(); 
    renderWeeklyReports();

    const wrapper = document.getElementById('nav-sub-wrapper');
    const list = document.getElementById('nav-sub-list');
    if (wrapper.classList.contains('nav-menu-open')) wrapper.classList.remove('nav-menu-open');
    if (list.classList.contains('mobile-fixed-dropdown')) {
      wrapper.appendChild(list); 
      list.classList.remove('mobile-fixed-dropdown'); 
    }
};

document.getElementById("btn-login").addEventListener("click", () => { 
  signInWithEmailAndPassword(auth, document.getElementById("login-email").value.trim(), document.getElementById("login-password").value.trim()).catch(e=>alert(e.message)); 
});
document.getElementById("btn-logout").addEventListener("click", () => signOut(auth));

function getNextWorkingDayStr(dateStr) {
  if (!dateStr) return ''; 
  let d = new Date(dateStr); 
  d.setDate(d.getDate() + 1);
  while (isHolidayOrWeekend(d)) {
    d.setDate(d.getDate() + 1);
  }
  return formatDateSafe(d);
}

window.checkWorkingDay = (input) => { 
  if (!input.value) return; 
  const d = new Date(input.value); 
  if (isHolidayOrWeekend(d)) { 
    alert("系統只能點選工作日！(已自動避開週末與國定假日)"); 
    input.value = ''; 
  } 
};

window.cascadeDatesIfSequential = (startRow) => {
    const container = document.getElementById("task-list-container");
    if (!container || container.dataset.cascadeMode !== 'sequential') return;

    const rows = Array.from(container.querySelectorAll('.task-row'));
    const startIndex = rows.indexOf(startRow);
    if (startIndex === -1) return;

    for (let i = startIndex; i < rows.length; i++) {
        const row = rows[i];
        const startInput = row.querySelector('.task-start');
        const daysInput = row.querySelector('.task-days');
        const endInput = row.querySelector('.task-end');

        if (!startInput.value) break; 
        const days = parseInt(daysInput.value) || 1;
        endInput.value = calculateEndDateByDays(startInput.value, days);
        endInput.min = startInput.value;

        if (i + 1 < rows.length) {
            const nextRow = rows[i + 1];
            const nextStartInput = nextRow.querySelector('.task-start');
            nextStartInput.value = getNextWorkingDayStr(endInput.value);
        }
    }
};

window.onTaskStartChange = (startInput, targetEndId) => {
  window.checkWorkingDay(startInput);
  if (!startInput.value) return;
  
  // 🌟 相容一般任務列與子專案細項列
  const row = startInput.closest('.task-row') || startInput.closest('.sub-task-item') || startInput.closest('.tpl-task-row') || startInput.closest('#general-edit-form') || startInput.closest('.modal-box');
  const endInput = typeof targetEndId === 'string' 
    ? document.getElementById(targetEndId) 
    : (row?.querySelector('.task-end') || row?.querySelector('.sub-task-end') || row?.querySelector('.tpl-task-end'));
  const daysInput = row?.querySelector('.task-days') || row?.querySelector('.sub-task-days') || row?.querySelector('.tpl-task-days') || row?.querySelector('#add-task-days') || row?.querySelector('#edit-val-days');

  if (endInput) {
    endInput.min = startInput.value;
    const days = daysInput ? parseInt(daysInput.value) || 1 : 1;
    endInput.value = calculateEndDateByDays(startInput.value, days);
  }

  if (row && row.classList.contains('task-row') && row.closest('#task-list-container')) {
    cascadeDatesIfSequential(row);
  }
};

window.onTaskDaysChange = (daysInput, targetStartId, targetEndId) => {
  const row = daysInput.closest('.task-row') || daysInput.closest('.sub-task-item') || daysInput.closest('.tpl-task-row') || daysInput.closest('#general-edit-form') || daysInput.closest('.modal-box');
  const startInput = typeof targetStartId === 'string' 
    ? document.getElementById(targetStartId) 
    : (row?.querySelector('.task-start') || row?.querySelector('.sub-task-start') || row?.querySelector('.tpl-task-start') || row?.querySelector('#add-task-start'));
  const endInput = typeof targetEndId === 'string' 
    ? document.getElementById(targetEndId) 
    : (row?.querySelector('.task-end') || row?.querySelector('.sub-task-end') || row?.querySelector('.tpl-task-end') || row?.querySelector('#add-task-end'));

  const days = parseInt(daysInput.value) || 1;
  if (startInput && startInput.value && endInput) {
    endInput.value = calculateEndDateByDays(startInput.value, days);
    endInput.min = startInput.value;
  }

  if (row && row.classList.contains('task-row') && row.closest('#task-list-container')) {
    cascadeDatesIfSequential(row);
  }
};
window.onTaskEndChange = (endInput, targetStartId, targetDaysId) => {
  window.checkWorkingDay(endInput);
  const row = endInput.closest('.task-row') || endInput.closest('.sub-task-item') || endInput.closest('.tpl-task-row') || endInput.closest('#general-edit-form') || endInput.closest('.modal-box');
  const startInput = typeof targetStartId === 'string' 
    ? document.getElementById(targetStartId) 
    : (row?.querySelector('.task-start') || row?.querySelector('.sub-task-start') || row?.querySelector('.tpl-task-start') || row?.querySelector('#add-task-start'));
  const daysInput = typeof targetDaysId === 'string' 
    ? document.getElementById(targetDaysId) 
    : (row?.querySelector('.task-days') || row?.querySelector('.sub-task-days') || row?.querySelector('.tpl-task-days') || row?.querySelector('#add-task-days'));

  if (startInput && startInput.value && endInput.value) {
    if (endInput.value < startInput.value) {
      alert("預計結束日不可早於開始日！");
      endInput.value = startInput.value;
    }
    const days = getWorkingDays(startInput.value, endInput.value);
    if (daysInput) daysInput.value = days;
  }

  if (row && row.classList.contains('task-row') && row.closest('#task-list-container')) {
    cascadeDatesIfSequential(row);
  }
};

window.addTaskRow = () => {
  const container = document.getElementById("task-list-container"); 
  const allRows = container.querySelectorAll('.task-row, .subproject-row');
  let defaultStart = "";

  if (allRows.length > 0) {
    const lastRow = allRows[allRows.length - 1];
    if (lastRow.classList.contains('task-row')) {
      // 若上一列是一般細項，抓該細項的結束日
      const lastEnd = lastRow.querySelector('.task-end')?.value;
      if (lastEnd) defaultStart = getNextWorkingDayStr(lastEnd);
    } else if (lastRow.classList.contains('subproject-row')) {
      // 🌟 若上一列是子專案，抓該子專案內部最後一個子細項的結束日
      const subEnds = Array.from(lastRow.querySelectorAll('.sub-task-end')).map(el => el.value).filter(Boolean);
      if (subEnds.length > 0) {
        subEnds.sort();
        const maxEnd = subEnds[subEnds.length - 1];
        defaultStart = getNextWorkingDayStr(maxEnd);
      }
    }
  }

  let defaultEnd = defaultStart || "";

  const div = document.createElement('div'); 
  div.className = "form-row task-row"; 
  div.style.marginBottom = "8px";
  div.innerHTML = `
    <div class="form-group" style="margin:0; flex:3;"><input type="text" class="input-control task-name" placeholder="細項名稱"></div>
    <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-start" value="${defaultStart}" onchange="onTaskStartChange(this, null)"></div>
    <div class="form-group" style="margin:0; width:65px; flex-shrink:0;"><input type="number" min="1" class="input-control task-days" value="1" placeholder="天數" title="工作天數" oninput="onTaskDaysChange(this, null, null)"></div>
    <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-end" value="${defaultEnd}" min="${defaultStart}" onchange="onTaskEndChange(this, null, null)"></div>
    <div style="display:flex; gap:4px; margin:0; flex-shrink:0;">
      <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, -1)" title="上移">↑</button>
      <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, 1)" title="下移">↓</button>
      <button type="button" class="action-btn danger" onclick="this.closest('.task-row').remove()" style="padding:8px 10px;">X</button>
    </div>
  `;
  container.appendChild(div);
};

window.moveTaskRow = (btn, direction) => {
  // 🌟 1. 抓取目前要移動的列 (支援一般任務列、子專案外框、子細項列)
  const row = btn.closest('.sub-task-item') || btn.closest('.task-row') || btn.closest('.tpl-task-row') || btn.closest('.subproject-row');
  if (!row) return;

  const parent = row.parentNode;
  if (!parent) return;

  if (direction === -1) {
    // 🌟 上移
    const prev = row.previousElementSibling;
    if (prev) {
      // 若上方是固定的「簽核送審」，不可超越
      if (prev.classList?.contains('is-approval-task')) return;
      parent.insertBefore(row, prev);
    }
  } else if (direction === 1) {
    // 🌟 下移
    const next = row.nextElementSibling;
    if (next) {
      // 將目前列插到「下下個元素」的前面，等同於移到下一個元素的後方
      parent.insertBefore(row, next.nextElementSibling);
    }
  }

  // 🌟 2. 移動後自動重新計算子細項序號 (1., 2., 3...)
  const subContainer = row.closest('.sub-tasks-container');
  if (subContainer) {
    if (typeof window.updateSubTaskNumbers === 'function') {
      window.updateSubTaskNumbers(subContainer);
    } else if (typeof window.recalcSubTaskNumbers === 'function') {
      window.recalcSubTaskNumbers();
    }
  }
};

window.setProjectFilter = (status) => {
  currentFilter = status;
  document.querySelectorAll('.kpi-card').forEach(el => el.classList.remove('active'));
  const activeBtn = document.getElementById('filter-' + status);
  if(activeBtn) activeBtn.classList.add('active');
  
  selectedProjectId = 'SUMMARY'; 
  renderProjects();
};

window.selectProject = (projId) => { 
  selectedProjectId = projId; 
  isEditMode = false;
  const editBtn = document.getElementById("btn-toggle-edit-mode");
  if(editBtn) {
     editBtn.innerHTML = "✏️ 開啟編輯模式";
     editBtn.style.background = "transparent";
  }
  renderProjects(); 
};

window.getAvailableTasks = (projId) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj || !proj.tasks || proj.isDeleted) return [];

  return proj.tasks.map((t, index) => ({ ...t, index })).filter(t => {
    // 1. 排除系統通知與尚未同意承接的任務
    if (t.name && t.name.includes("[系統通知]")) return false;
    if (t.isPendingAcceptance === true) return false;

    // 2. 必須是自己的任務 (或未指派但自己為開案者)
    const isMyTask = (t.assigneeId === viewingUserId) || (!t.assigneeId && proj.ownerId === viewingUserId);
    if (!isMyTask) return false;

    // 3. 🌟 開放 0% ~ 99% 未完成細項皆可選擇回報
    const prog = parseInt(t.progress) || 0;
    if (!t.isCompleted && prog < 100) return true;

    // 4. 若已達 100% 完成：只要送出過週報即鎖定不再顯示
    if (t.reportedCompleted === true) return false;

    const taskCompletedTime = t.completedAt ? new Date(t.completedAt.replace(/-/g, '/')).getTime() : 0;
    const alreadyReported = allWeeklyData.some(w => {
      if (w.ownerId !== viewingUserId) return false;
      const reportTime = w.createdAt && typeof w.createdAt.toDate === 'function' ? w.createdAt.toDate().getTime() : Date.now();
      const hasTask = (w.items || []).some(item => (item.projectId === proj.id || item.projId === proj.id) && String(item.taskId) === String(t.index));
      return hasTask && reportTime >= (taskCompletedTime - 60000);
    });

    return !alreadyReported;
  });
};

window.getAvailableAdHocEvents = () => {
  const myAdHocs = allAdHocData.filter(e => e.ownerId === viewingUserId);
  return myAdHocs.filter(evt => {
    if (!evt.isCompleted) return true;
    // 🌟 已完成的事件紀錄：只要送出過週報，立即鎖定不再顯示！
    if (evt.reportedCompleted === true) return false; 
    
    const evtCompletedTime = evt.completedAt ? new Date(evt.completedAt.replace(/-/g, '/')).getTime() : 0;
    const alreadyReported = allWeeklyData.some(w => {
      if (w.ownerId !== viewingUserId) return false;
      const reportTime = w.createdAt && typeof w.createdAt.toDate === 'function' ? w.createdAt.toDate().getTime() : Date.now();
      const hasItem = (w.items || []).some(item => (item.projectId === 'SPECIAL_ADHOC' || item.projId === 'SPECIAL_ADHOC') && String(item.taskId) === String(evt.id));
      return hasItem && reportTime >= (evtCompletedTime - 60000); 
    });
    return !alreadyReported;
  });
};

function getAdHocDateStr(evt) {
  if (evt.startDate) return evt.startDate;
  if (evt.createdAt && evt.createdAt.toDate) return evt.createdAt.toDate().toISOString().split('T')[0];
  return new Date().toISOString().split('T')[0];
}

function spansYear(p, y) {
  if(y === 'all') return true;
  if(!p.tasks || p.tasks.length === 0) {
      const createdDate = p.createdAt && typeof p.createdAt.toDate === 'function' ? p.createdAt.toDate() : new Date();
      return createdDate.getFullYear() === y;
  }
  let min = "9999-12-31", max = "0000-01-01";
  p.tasks.forEach(t => { 
      if (t.start < min) min = t.start; 
      if (t.end > max) max = t.end; 
  });
  const startY = parseInt(min.substring(0,4));
  const endY = parseInt(max.substring(0,4));
  return y >= startY && y <= endY;
}

function isWithin7DaysGracePeriod(proj) {
  if (!proj || !proj.createdAt) return false;
  let createdTime;
  if (typeof proj.createdAt.toMillis === 'function') {
    createdTime = proj.createdAt.toMillis();
  } else if (proj.createdAt.seconds) {
    createdTime = proj.createdAt.seconds * 1000;
  } else {
    createdTime = Date.now(); 
  }
  const diffDays = (Date.now() - createdTime) / (1000 * 60 * 60 * 24);
  return diffDays <= 7;
}

function getGraceDaysLeft(proj) {
  if (!proj || !proj.createdAt) return 0;
  let createdTime;
  if (typeof proj.createdAt.toMillis === 'function') {
    createdTime = proj.createdAt.toMillis();
  } else if (proj.createdAt.seconds) {
    createdTime = proj.createdAt.seconds * 1000;
  } else {
    createdTime = Date.now(); 
  }
  const diffDays = (Date.now() - createdTime) / (1000 * 60 * 60 * 24);
  return Math.max(0, Math.ceil(7 - diffDays));
}

function getDynamicallyShiftedTasks(proj, todayStr) {
    // 🌟 在複製任務時，先綁定每一項在資料庫的原始真實索引 (_rawIndex)
    let displayTasks = (proj.tasks || []).map((t, idx) => ({ ...t, _rawIndex: idx }));
    
    if (proj.status === 'paused' && proj.pauseHistory && proj.pauseHistory.length > 0) {
        const lastPause = proj.pauseHistory[proj.pauseHistory.length - 1];
        if (!lastPause.end) {
            let shift = getWorkingDays(lastPause.start, todayStr);
            let currentShiftDays = Math.max(0, shift - 1);
            if (currentShiftDays > 0) {
                displayTasks = displayTasks.map(t => {
                    if (t.isCompleted) return t;
                    if (t.start >= lastPause.start) return { ...t, start: calculateEndDateByDays(t.start, currentShiftDays + 1), end: calculateEndDateByDays(t.end, currentShiftDays + 1) };
                    if (t.end >= lastPause.start) return { ...t, end: calculateEndDateByDays(t.end, currentShiftDays + 1) };
                    return t;
                });
            }
        }
    }
    return displayTasks;
}

// 🌟 效能極致優化：畫面重繪防抖排程器（防止手機端連續重繪卡死）
let renderDebounceTimer = null;
window.triggerProjectsUpdate = function() {
  if (renderDebounceTimer) clearTimeout(renderDebounceTimer);
  renderDebounceTimer = setTimeout(() => {
    if (typeof renderProjects === 'function') {
      renderProjects();
    }
    // 🌟 核心修復：將系統通知的紅點計算也加入防抖排程，確保在資料完全穩定後與畫面同步刷新
    if (typeof window.renderNotifications === 'function') {
      window.renderNotifications();
    }
  }, 80);
};

function renderProjects() {
  fixHeaders(); 
  checkEditModeVisibility();

  const isViewingSelf = (viewingUserId === auth.currentUser.uid);
  const myDept = currentUserData.dept || "設計部";
  const targetUser = allUsersList.find(u => u.uid === viewingUserId);
  const targetDept = isViewingSelf ? myDept : (targetUser?.dept || "設計部");
  
  const yearFilterVal = document.getElementById('project-year-filter')?.value || new Date().getFullYear().toString();
  const selectedYear = yearFilterVal === 'all' ? 'all' : parseInt(yearFilterVal);
  const todayStr = getTodayStr();
  // 🌟 抓取搜尋關鍵字 (轉小寫便於比對)
  const searchKeyword = (document.getElementById('project-search-keyword')?.value || "").trim().toLowerCase();
  // 🌟 1. 先將「正常專案」與「已刪除專案 (回收筒)」分流
  const normalProjects = allProjectsData.filter(p => p.isDeleted !== true);
  
  // 抓出屬於當前檢視人員的回收筒專案 (管理員可看全部)
  const trashedProjects = allProjectsData.filter(p => p.isDeleted === true && (p.ownerId === viewingUserId || currentUserData.role === 'admin'));
  
  // 更新 KPI 卡片上的「回收筒」數字
  const elTrash = document.getElementById('stat-trash');
  if (elTrash) elTrash.innerText = trashedProjects.length;

  // 1. 自己開案的正常專案 (使用 normalProjects，排除已刪除)
  const userProjects = normalProjects.filter(p => p.ownerId === viewingUserId);
  const userAdHocs = allAdHocData.filter(e => e.ownerId === viewingUserId);

  // 2. 開放瀏覽專案：部門被開放瀏覽，或透過「協作成員管理(👥)」指定加入者 (非開案者)
  const viewOnlyProjects = normalProjects.filter(p => {
    if (p.ownerId === viewingUserId) return false;

    const collabs = Array.isArray(p.collaborators) ? p.collaborators : [];
    const isDeptCollab = collabs.includes(targetDept);
    
    // 檢查是否有被手動邀請，且其所屬部門確實仍在允許範圍或為直接協作
    const isDirectCollab = Array.isArray(p.collaboratorUids) && p.collaboratorUids.includes(viewingUserId);

    // 🌟 若部門未開放瀏覽，且不是指派成員，立即排除
    if (!isDeptCollab && !isDirectCollab) return false;

    // 🌟 核心過濾：檢查該人員在此專案中是否「已有進行中的任務」
    const hasMyOngoingTasks = (p.tasks || []).some(t => 
      t.assigneeId === viewingUserId && 
      !t.name?.includes("[系統通知]") && 
      !t.isPendingAcceptance && 
      !t.isCompleted
    );

    // 若名下已有未完成任務，專案自動移至「未完成」，不再留在「開放瀏覽」
    return !hasMyOngoingTasks;
  });
  // 3. 有細項指派給自己的專案 (必須是「已同意承接」且非開案者，未同意前不列入專案列表)
  const assignedProjects = normalProjects.filter(p => {
    const hasMyAcceptedTask = (p.tasks || []).some(t => t.assigneeId === viewingUserId && !t.name?.includes("[系統通知]") && !t.isPendingAcceptance);
    return hasMyAcceptedTask && p.ownerId !== viewingUserId;
  });

  // 🌟 4. 新增：若為採購部人員，自動同步「指派給陳珮琪」的採購專案 (供唯讀共享)
  const isViewingUserProcure = (targetDept === "採購部");
  const procureSharedProjects = normalProjects.filter(p => {
    if (p.ownerId === viewingUserId) return false;
    if (!isViewingUserProcure) return false;

    // 檢查專案中是否含有「指派給陳珮琪」且包含「簽核送審」的採購子專案
    return (p.tasks || []).some(t => 
      t.isSubProjectTask && 
      (t.assigneeName?.includes("陳珮琪") || t.assigneeName?.includes("陳佩琪"))
    );
  });

  const allInvolvedProjectsMap = new Map();
  userProjects.forEach(p => allInvolvedProjectsMap.set(p.id, p));
  viewOnlyProjects.forEach(p => allInvolvedProjectsMap.set(p.id, p));
  assignedProjects.forEach(p => allInvolvedProjectsMap.set(p.id, p));
  procureSharedProjects.forEach(p => allInvolvedProjectsMap.set(p.id, p)); // 🌟 注入採購共享專案

  // 🌟 修復核心漏洞 1：若為管理員/主管，或專案當前審核人是自己，將所有簽核中與退回中的專案納入檢視
  allProjectsData.forEach(p => {
    const isApproval = (p.status === 'pending_approval');
    const isRejected = (p.status === 'rejected' || p.approvalConfig?.approvalStatus === 'rejected');

    // 🌟 1. 已退回：只有申請人 (ownerId) 本人可見
    if (isRejected) {
      if (p.ownerId === viewingUserId) {
        allInvolvedProjectsMap.set(p.id, p);
      }
    } 
    // 🌟 2. 簽核中：只有開案者、或當前輪到的審核人可見；若已指派出去了，原主管不再保留
    else if (isApproval) {
      const cfg = p.approvalConfig || {};
      const isCurrentTurn = cfg.currentAssigneeUid ? (cfg.currentAssigneeUid === auth.currentUser?.uid) : (currentUserData.role === 'admin' || currentUserData.role === 'top_manager');
      if (p.ownerId === viewingUserId || isCurrentTurn) {
        allInvolvedProjectsMap.set(p.id, p);
      }
    }
  });
  
  const allInvolvedProjects = Array.from(allInvolvedProjectsMap.values()).map(p => {
      const shiftedTasks = getDynamicallyShiftedTasks(p, todayStr);
      const cleanTasks = shiftedTasks.filter(t => {
          if (!t || !t.name) return false;
          if (t.name.includes("[系統通知]")) return false;
          if (t.parentSubProject === "專案審核通知" || t.parentSubProject === "專案指派確認" || t.parentSubProject === "協作指派審核") return false;
          return true;
      });
      return { ...p, tasks: cleanTasks };
  });

  let countOngoing = 0, countCompleted = 0, countDelayed = 0, countPendingApproval = 0;
  let projectsOngoing = [], projectsCompleted = [], projectsDelayed = [], projectsPendingApproval = [];

  allInvolvedProjects.forEach(p => {
    const isRealOwner = (p.ownerId === viewingUserId);

    // 🌟 1. 關鍵字搜尋防呆：只有在使用者真正有輸入字詞時才過濾
    if (searchKeyword && searchKeyword.length > 0) {
      const pTitle = (p.title || "").toLowerCase();
      const matchTitle = pTitle.includes(searchKeyword);
      const matchTask = (p.tasks || []).some(t => {
        const tName = (t.name || "").toLowerCase();
        const subName = (t.parentSubProject || "").toLowerCase();
        return tName.includes(searchKeyword) || subName.includes(searchKeyword);
      });

      if (!matchTitle && !matchTask) {
        return; // 確實不包含關鍵字才略過
      }
    }

    const isApproval = (p.status === 'pending_approval');
    const isRejected = (p.status === 'rejected' || p.approvalConfig?.approvalStatus === 'rejected');
    // 🌟 1. 新增：判斷是否為暫停申請中、或恢復申請中
    const isPauseOrResumeRequested = (p.status === 'pause_requested' || p.status === 'resume_requested');

    // 🌟 2. 退回案件：只有開案者計算並列入
    if (isRejected) {
      if (isRealOwner) {
        countPendingApproval++;
        projectsPendingApproval.push(p);
      }
      return;
    }

    // 🌟 3. 簽核中案件（包含：開案簽核、申請暫停審核中、申請恢復審核中）
    if (isApproval || isPauseOrResumeRequested) {
      const isTopOrAdmin = (currentUserData.role === 'admin' || currentUserData.role === 'top_manager');
      
      if (isPauseOrResumeRequested) {
        // 暫停/恢復審核：開案者本人、或具備審核權限的最高主管/管理員，都會在「簽核中」看到它
        if (isRealOwner || isTopOrAdmin) {
          countPendingApproval++;
          projectsPendingApproval.push(p);
        }
      } else {
        // 一般開案簽核流程
        const cfg = p.approvalConfig || {};
        const isMyTurn = cfg.currentAssigneeUid ? (cfg.currentAssigneeUid === auth.currentUser?.uid) : isTopOrAdmin;
        if (isRealOwner || isMyTurn) {
          countPendingApproval++;
          projectsPendingApproval.push(p);
        }
      }
      return; // 👈 關鍵：直接截斷，不進入下方的未完成清單！
    }

    // 🌟 4. 任務完成與未完成計算
    let relevantTasks = [];
    // 判斷是否為採購共享專案（目前為採購部人員且專案屬於陳珮琪的採購案件）
    const isSharedProcureProj = isViewingUserProcure && (p.tasks || []).some(t => 
      t.isSubProjectTask && (t.assigneeName?.includes("陳珮琪") || t.assigneeName?.includes("陳佩琪"))
    );

    if (isRealOwner) {
      relevantTasks = (p.tasks || []).filter(t => !t.name || !t.name.includes("[系統通知]"));
    } else if (isSharedProcureProj) {
      // 🌟 其他採購人員：以陳珮琪名下的採購子專案細項狀態作為計算依據
      relevantTasks = (p.tasks || []).filter(t => 
        t.isSubProjectTask && 
        (t.assigneeName?.includes("陳珮琪") || t.assigneeName?.includes("陳佩琪")) && 
        !t.name?.includes("[系統通知]")
      );
    } else {
      relevantTasks = (p.tasks || []).filter(t => 
        t.assigneeId === viewingUserId && 
        !t.name?.includes("[系統通知]") && 
        t.isPendingAcceptance !== true
      );
    }

    // 若非開案者且名下無任何任務，不計入未完成
    if (!isRealOwner && relevantTasks.length === 0) {
      return; 
    }

    const isAllDone = relevantTasks.length > 0 ? relevantTasks.every(t => t.isCompleted) : false;
    const hasDelay = relevantTasks.length > 0 ? relevantTasks.some(t => !t.isCompleted && todayStr > t.end) : false;
    const inYear = spansYear(p, selectedYear);

    // 🌟 5. 正式推入未完成
    if (!isAllDone) {
      countOngoing++; 
      projectsOngoing.push(p); 
    }
    if (hasDelay) { 
      countDelayed++; 
      projectsDelayed.push(p); 
    }
    if (isAllDone && inYear && relevantTasks.length > 0) {
      countCompleted++;
      projectsCompleted.push(p);
    }
  });

  const filteredAdHocs = userAdHocs.filter(e => {
    if (!searchKeyword) return true;
    return (e.title || "").toLowerCase().includes(searchKeyword) || (e.reason || "").toLowerCase().includes(searchKeyword);
  });

  let adHocsOngoing = filteredAdHocs.filter(e => !e.isCompleted);
  let adHocsDelayed = filteredAdHocs.filter(e => !e.isCompleted && e.startDate < todayStr);
  let adHocsCompleted = filteredAdHocs.filter(e => e.isCompleted && (selectedYear === 'all' || parseInt(getAdHocDateStr(e).substring(0,4)) === selectedYear));

  countOngoing += adHocsOngoing.length;
  countCompleted += adHocsCompleted.length;
  countDelayed += adHocsDelayed.length;

  const elOngoing = document.getElementById('stat-ongoing');
  if(elOngoing) elOngoing.innerText = countOngoing; 
  const elCompleted = document.getElementById('stat-completed');
  if(elCompleted) elCompleted.innerText = countCompleted; 
  const elDelay = document.getElementById('stat-delay');
  if(elDelay) elDelay.innerText = countDelayed;
  const elCollab = document.getElementById('stat-collab');
  if(elCollab) elCollab.innerText = viewOnlyProjects.length; // 開放瀏覽數量
  const elPendingApp = document.getElementById('stat-pending-approval');
  if(elPendingApp) elPendingApp.innerText = countPendingApproval;

  let activeList = [];
  let activeAdHocs = [];

  if (currentFilter === 'ongoing') {
      activeList = projectsOngoing;
      activeAdHocs = adHocsOngoing;
  } else if (currentFilter === 'completed') {
      activeList = projectsCompleted;
      activeAdHocs = adHocsCompleted;
  } else if (currentFilter === 'delayed') {
      activeList = projectsDelayed;
      activeAdHocs = adHocsDelayed;
  } else if (currentFilter === 'collab') {
      activeList = viewOnlyProjects;
      activeAdHocs = [];
  } else if (currentFilter === 'pending_approval') {
      activeList = projectsPendingApproval;
      activeAdHocs = [];
  } else if (currentFilter === 'trash') {
      // 🌟 新增：點選回收筒時，只列出已刪除的專案
      activeList = trashedProjects;
      activeAdHocs = [];
  }
  
  activeList = Array.from(new Set(activeList)); 

  if (selectedProjectId !== 'SUMMARY') {
    if (!activeList.find(p => p.id === selectedProjectId)) selectedProjectId = 'SUMMARY';
  }

  const tabsContainer = document.getElementById("project-tabs-container");
  const detailView = document.getElementById("project-detail-view");
  const summaryView = document.getElementById("project-summary-view");
  const emptyState = document.getElementById("empty-state");
  if(tabsContainer) tabsContainer.innerHTML = "";

  if (activeList.length === 0 && activeAdHocs.length === 0) { 
    if(detailView) detailView.style.display = "none"; 
    if(summaryView) summaryView.style.display = "none"; 
    if(emptyState) emptyState.style.display = "block"; 
    return; 
  }

  if (selectedProjectId !== 'SUMMARY' && tabsContainer) {
    const summaryBtn = document.createElement("button");
    summaryBtn.className = `proj-tab`;
    summaryBtn.style.border = "2px solid #8b5cf6"; 
    summaryBtn.style.color = "#8b5cf6";            
    summaryBtn.style.fontWeight = "bold";          
    summaryBtn.innerText = "🔙 返回列表"; 
    summaryBtn.onclick = () => selectProject('SUMMARY'); 
    tabsContainer.appendChild(summaryBtn);
  }

  activeList.forEach(p => {
    const isPendingPause = (p.status === 'pause_requested');
    const isPaused = (p.status === 'paused');
    const isApproval = (p.status === 'pending_approval');
    const isRejected = (p.status === 'rejected' || p.approvalConfig?.approvalStatus === 'rejected');
    
    const btn = document.createElement("button"); 
    btn.className = `proj-tab ${p.id === selectedProjectId ? 'active' : ''}`;
    btn.title = p.title || '未命名專案';
    
    let tabText = p.title || '未命名專案';

    // 🌟 若為其他採購人員瀏覽陳珮琪的採購專案，Tab 按鈕名稱前加上 👁️
    const myCurrentDept = currentUserData.dept || "設計部";
    const myCurrentName = currentUserData.name || "";
    const isOtherProcureViewer = (myCurrentDept === "採購部") && 
      !myCurrentName.includes("陳珮琪") && !myCurrentName.includes("陳佩琪") && 
      p.ownerId !== auth.currentUser?.uid && currentUserData.role !== 'admin';

    const isPeichiProcure = (p.tasks || []).some(t => 
      t.isSubProjectTask && (t.assigneeName?.includes("陳珮琪") || t.assigneeName?.includes("陳佩琪"))
    );

    if (isOtherProcureViewer && isPeichiProcure) {
      tabText = `👁️ ` + tabText;
    }
    if (isApproval) tabText = `⏳ ` + tabText;
    if (isRejected) tabText = `❌ ` + tabText; // 🌟 標註退回圖示
    if (isPendingPause) tabText += ` 🔔`;
    if (isPaused) tabText += ` 🛑`;
    
    btn.innerHTML = `<span>${tabText}</span>`;
    
    if (isApproval) {
      btn.style.border = "2px solid #f59e0b";
      btn.style.color = "#b45309";
    } else if (isRejected) {
      btn.style.border = "2px solid #ef4444";
      btn.style.color = "#b91c1c";
    }
    btn.onclick = () => selectProject(p.id); 
    if(tabsContainer) tabsContainer.appendChild(btn);
  });

  if(emptyState) emptyState.style.display = "none"; 

  // ==========================================
  // 檢視 1：列表總覽 (SUMMARY)
  // ==========================================
  if (selectedProjectId === 'SUMMARY') {
    if(detailView) detailView.style.display = "none"; 
    if(summaryView) summaryView.style.display = "block";
    
    let summaryLabel = "未完成";
    if (currentFilter === 'completed') summaryLabel = "已完成";
    else if (currentFilter === 'delayed') summaryLabel = "Delay";
    else if (currentFilter === 'collab') summaryLabel = "開放瀏覽";
    else if (currentFilter === 'pending_approval') summaryLabel = "簽核中";
    else if (currentFilter === 'trash') summaryLabel = "🗑️ 回收筒"; // 🌟 新增這行
    
    const panelHeadSpan = document.querySelector('#project-summary-view .panel-head span');
    if (panelHeadSpan) panelHeadSpan.innerText = `⭐ 專案清單 (${summaryLabel})`;

    const sumLeftBody = document.getElementById("gantt-summary-left-body");
    if(sumLeftBody) sumLeftBody.innerHTML = "";
    
    const ganttTasksSum = [];
    let combinedItems = [];
    let sIdx = 0;

    activeList.forEach(p => {
      let tasksForTimeline = p.tasks || []; 
      let minStart = "9999-12-31"; 
      let maxEnd = "0000-01-01"; 
      if (tasksForTimeline.length === 0) {
          minStart = getTodayStr();
          maxEnd = getTodayStr();
      } else {
          tasksForTimeline.forEach(t => { 
            if (t.start && t.start < minStart) minStart = t.start; 
            if (t.end && t.end > maxEnd) maxEnd = t.end; 
          });
          if (minStart === "9999-12-31") minStart = getTodayStr();
          if (maxEnd === "0000-01-01") maxEnd = getTodayStr();
      }

      let avgProg = 0;
      let isDone = false;
      let hasDelay = false;

      if (tasksForTimeline.length > 0) {
        let totalProg = 0;
        tasksForTimeline.forEach(t => totalProg += (t.progress || 0));
        avgProg = Math.round(totalProg / tasksForTimeline.length);
        isDone = tasksForTimeline.every(t => t.isCompleted);
        hasDelay = tasksForTimeline.some(t => !t.isCompleted && todayStr > t.end);
      }
      
      combinedItems.push({
        type: 'project', 
        sortDate: new Date(minStart.replace(/-/g, '/')).getTime() || 0, 
        idStr: `s_p_${sIdx++}`,
        projId: p.id,
        title: p.title || '未命名專案',
        start: minStart, 
        end: maxEnd, 
        progress: avgProg, 
        isDone: isDone, 
        hasDelay: hasDelay, 
        status: p.status,
        custom_class: isDone ? 'bar-success' : (p.color || 'bar-primary'),
        ownerName: p.ownerName || '未知'
      });
    });

    activeAdHocs.forEach(evt => {
      let eDate = getAdHocDateStr(evt);
      let prog = evt.isCompleted ? 100 : 0;
      
      // 🌟 依預計工時換算所需工作天數 (每天 8 小時)
      const hours = evt.estHours || 1;
      const daysNeeded = Math.max(1, Math.ceil(hours / 8));
      const estEndDate = calculateEndDateByDays(eDate, daysNeeded);
      
      // 超過預計天數才算 Delay
      let hasDelay = !evt.isCompleted && (todayStr > estEndDate);
      
      combinedItems.push({
        type: 'adhoc', 
        sortDate: new Date(eDate.replace(/-/g, '/')).getTime() || 0, 
        idStr: `s_e_${sIdx++}`,
        title: evt.title || '未命名事件', 
        start: eDate, 
        end: estEndDate, 
        progress: prog, 
        isDone: evt.isCompleted, 
        hasDelay: hasDelay, 
        custom_class: 'bar-danger',
        ownerName: evt.ownerName || '未知'
      });
    });

    combinedItems.sort((a, b) => a.sortDate - b.sortDate);

    combinedItems.forEach(item => {
      ganttTasksSum.push({ id: item.idStr, name: item.title, start: item.start, end: item.end, progress: item.progress, custom_class: item.custom_class });
      const row = document.createElement("div"); 
      row.className = "gantt-row";

      if (item.type === 'project') {
        const origProj = allProjectsData.find(p => p.id === item.projId);

        // 🌟 正確判定：排除系統通知干擾，只依據專案本質判斷是否為協作
        const isCollab = (origProj?.approvalConfig?.isApplyCollab === true) || 
                 (origProj?.tasks || []).some(t => 
                   !t.name?.includes("[系統通知]") && 
                   t.parentSubProject !== "專案審核通知" && 
                   t.parentSubProject !== "專案指派確認" && 
                   (t.name?.includes("協作流程") || t.parentSubProject?.includes("協作"))
                 );
        
        // 🌟 判斷是否為「其他採購人員」正在檢視陳珮琪的採購專案
        const myCurrentDept = currentUserData.dept || "設計部";
        const myCurrentName = currentUserData.name || "";
        const isOtherProcureViewer = (myCurrentDept === "採購部") && 
          !myCurrentName.includes("陳珮琪") && !myCurrentName.includes("陳佩琪") && 
          origProj?.ownerId !== auth.currentUser?.uid && 
          currentUserData.role !== 'admin';

        const isPeichiProcureProj = (origProj?.tasks || []).some(t => 
          t.isSubProjectTask && (t.assigneeName?.includes("陳珮琪") || t.assigneeName?.includes("陳佩琪"))
        );

        // 🌟 如果是其他採購人員同步過來的案子，在圖示前加上 👁️
        let projIcon = isCollab ? "👥" : "🗂️";
        if (isOtherProcureViewer && isPeichiProcureProj) {
          projIcon = isCollab ? "👁️👥" : "👁️🗂️";
        }
        
        // 🌟 協作專案字體設為藍色 (#2563eb)，一般專案維持原深色 (#0f172a)
        const titleColor = isCollab ? "#2563eb" : "#0f172a";

        let statusText = item.isDone ? '<span style="color:var(--success); font-weight:700;">完成</span>' : `<span>${item.progress}%</span>`;
        if (item.status === 'pending_approval') {
          statusText = '<span style="color:var(--warning); font-weight:700;">⏳ 簽核中</span>';
        } else if (item.status === 'rejected' || origProj?.approvalConfig?.approvalStatus === 'rejected') {
          statusText = '<span style="color:var(--danger); font-weight:700;">❌ 已退回</span>';
        } else if (item.hasDelay && !item.isDone) {
          statusText = '<span style="color:var(--danger); font-weight:700;">Delay</span>';
        }

        let badgeHtml = "";
        if (item.status === 'pause_requested') {
            badgeHtml = `<span style="background: rgba(245, 158, 11, 0.15); color: #b45309; border: 1px solid rgba(245, 158, 11, 0.4); padding: 2px 6px; border-radius: 4px; font-size: 11px; margin-right: 6px; flex-shrink: 0; white-space: nowrap;">🔔 待審核暫停</span>`;
        } else if (item.status === 'paused') {
            badgeHtml = `<span style="background: rgba(239, 68, 68, 0.15); color: #b91c1c; border: 1px solid rgba(239, 68, 68, 0.4); padding: 2px 6px; border-radius: 4px; font-size: 11px; margin-right: 6px; flex-shrink: 0; white-space: nowrap;">🛑 暫停</span>`;
        }

        // 🌟 依 titleColor 套用字體顏色
        let titleDisplay = `${badgeHtml}<span style="color:${titleColor}; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${projIcon} ${item.title}</span>`;
          
        const parseMD = (dStr) => {
          if (!dStr) return '-';
          const parts = dStr.split('-');
          return parts.length >= 3 ? `${parseInt(parts[1], 10)}/${parseInt(parts[2], 10)}` : dStr;
        };
        const sMD = parseMD(item.start);
        const eMD = parseMD(item.end);

        row.innerHTML = `<div class="col-sum-name clickable" title="點擊前往專案：${item.title}" onclick="selectProject('${item.projId}')" style="display:flex; align-items:center; overflow:hidden;">${titleDisplay}</div><div class="col-sum-date" style="display:flex; flex-direction:column; align-items:center; line-height:1.25;"><div>${sMD}</div><div style="color:#c2410c; font-weight:600;">${eMD}</div></div><div class="col-sum-prog">${statusText}</div><div class="col-sum-owner" title="開案者：${item.ownerName}">${item.ownerName}</div>`;
      } else {
        let statusText = item.isDone ? '<span style="color:var(--success); font-weight:700;">完成</span>' : '處理中';
        if (item.hasDelay && !item.isDone) {
            statusText = '<span style="color:var(--danger); font-weight:700;">Delay</span>';
        }
        row.innerHTML = `<div class="col-sum-name" title="${item.title}" style="display:flex; align-items:center; overflow:hidden;"><span style="color:var(--danger); font-weight:700; white-space:nowrap;">🚨 ${item.title}</span></div><div class="col-sum-date"><span>${item.start.substring(5)}</span></div><div class="col-sum-prog">${statusText}</div><div class="col-sum-owner" title="開案者：${item.ownerName}">${item.ownerName}</div>`;
      }
      if(sumLeftBody) sumLeftBody.appendChild(row);
    });
    setTimeout(window.updateNameScrollbars, 50); // 👈 新增這一行：自動檢查主專案名稱是否超寬
    
    if (ganttTasksSum.length > 0) {
      document.getElementById("gantt-chart-summary-container").innerHTML = '<div id="gantt-chart-summary"></div>';
      setTimeout(() => {
        if (document.getElementById("tab-projects").style.display === "none") return;
        summaryGanttInstance = new Gantt("#gantt-chart-summary", ganttTasksSum, { 
          view_mode: 'Day', 
          language: 'zh', 
          header_height: 50, 
          bar_height: 20, 
          padding: 18, 
          readonly: true 
        });
        patchGanttVisuals(summaryGanttInstance, '#gantt-chart-summary-container');
        scrollToTodayMinus2Days(summaryGanttInstance, '#gantt-chart-summary-container'); 
      }, 100); 
    } else { 
      document.getElementById("gantt-chart-summary-container").innerHTML = ''; 
    }
    return;
  }

  // ==========================================
  // 檢視 2：專案詳細內容檢視
  // ==========================================
  if(summaryView) summaryView.style.display = "none"; 
  if(detailView) detailView.style.display = "block";
  const activeProj = activeList.find(p => p.id === selectedProjectId);
  if(!activeProj) return; 

  const isProjOwner = (activeProj.ownerId === auth.currentUser.uid);
  const isGlobalAdmin = (currentUserData.role === 'admin');
  const inGracePeriod = isWithin7DaysGracePeriod(activeProj);
  const collabList = Array.isArray(activeProj.collaborators) ? activeProj.collaborators : [];
  const hasViewOnly = collabList.length > 0;
  
  // 🌟 協作成員判定：已被開案者加入名單者
  const isCollabMember = Array.isArray(activeProj.collaboratorUids) && activeProj.collaboratorUids.includes(auth.currentUser.uid);

  // 🌟 判定是否為「其他採購人員」檢視陳珮琪的專案（純瀏覽身分）
  const myCurrentDept = currentUserData.dept || "設計部";
  const myCurrentName = currentUserData.name || "";
  const isOtherProcureViewer = (myCurrentDept === "採購部") && 
    !myCurrentName.includes("陳珮琪") && !myCurrentName.includes("陳佩琪") && 
    !isProjOwner && !isGlobalAdmin;

  // 🌟 控制權限：若為其他採購瀏覽者，強制鎖為 false，禁止新增細項/子專案與編輯主資訊
  let canOperateProject = isOtherProcureViewer ? false : (isGlobalAdmin || isProjOwner || isCollabMember);
  let canEditMainProj = isOtherProcureViewer ? false : ((isGlobalAdmin && isEditMode) || (isProjOwner && inGracePeriod));

  let procureViewBadge = isOtherProcureViewer ? `<span class="pill" style="background:#e0e7ff; color:#3730a3; margin-left:8px; font-weight:bold;">👁️ 採購部唯讀檢視</span>` : '';

  let editProjBtn = canEditMainProj ? `<button class="action-btn" onclick="openGeneralEdit('project', '${activeProj.id}')" style="margin-left:8px; padding:2px 6px;">✏️ 編輯主資訊</button>` : '';
  let viewOnlyBadge = hasViewOnly ? `<span class="pill" style="background:#f1f5f9; color:#475569; border:1px solid #cbd5e1; margin-left:8px;">👁️ 開放瀏覽：<span style="color:#0f172a; font-weight:600;">${collabList.join(', ')}</span></span>` : '';
  let graceBadge = (inGracePeriod && canOperateProject) ? `<span class="pill pill-success" style="margin-left:8px;">🟢 自由編輯期 (剩餘 ${getGraceDaysLeft(activeProj)} 天)</span>` : '';
  let titleDisplayName = `<span style="color:#2563eb; font-weight:700; word-break: break-all;">${activeProj.title || '未命名專案'}</span>`;
  
  let approvalLogBtn = (activeProj.approvalHistory && activeProj.approvalHistory.length > 0)
    ? `<button class="action-btn" onclick="openApprovalLogModal('${activeProj.id}')" style="margin-left:8px; border-color:#818cf8; color:#4f46e5; font-weight:bold; padding:2px 6px;" title="查看簽核紀錄">📜</button>`
    : '';

  let statusBadge = "";
  let pauseBtnHtml = "";
  let resubmitBtnHtml = ""; // 🌟 新增：重新送審按鈕容器
  const isAdminOrTop = currentUserData.role === 'admin' || currentUserData.role === 'top_manager';

  if (activeProj.status === 'pending_approval') {
      statusBadge = `<span class="pill pill-warning" style="margin-left:8px; white-space:nowrap;">⏳ 簽核審查中</span>`;
  } else if (activeProj.status === 'rejected') {
      // 🌟 當專案被退回時，顯示紅底退回標籤；若當前使用者為開案者，則顯示重新送審按鈕
      statusBadge = `<span class="pill pill-danger" style="margin-left:8px; white-space:nowrap;">❌ 專案已被退回</span>`;
      if (activeProj.ownerId === auth.currentUser.uid) {
          resubmitBtnHtml = `<button class="action-btn" onclick="openResubmitModal('${activeProj.id}')" style="margin-left:8px; background:#4f46e5; color:#fff; border:none; padding:3px 10px; font-weight:bold; border-radius:4px; cursor:pointer;">🔄 重新送審</button>`;
      }
  } else if (activeProj.status === 'pause_requested') {
      statusBadge = `<span class="pill pill-warning" style="margin-left:8px; white-space:nowrap;">⏸️ 暫停審核中 (${activeProj.pauseRequestedBy || '有人'} 申請)</span>`;
      if (isAdminOrTop) {
          pauseBtnHtml = `<button class="action-btn" onclick="approvePause('${activeProj.id}')" style="margin-left:8px; background:var(--danger); color:#fff; border:none; padding:4px 10px; width:auto; display:inline-block; font-weight:bold;">同意暫停</button><button class="action-btn" onclick="rejectPause('${activeProj.id}')" style="margin-left:4px; padding:4px 10px; width:auto; display:inline-block; font-weight:bold;">退回</button>`;
      }
  } else if (activeProj.status === 'resume_requested') {
      statusBadge = `<span class="pill pill-warning" style="margin-left:8px; white-space:nowrap;">⏳ 恢復審核中 (${activeProj.resumeRequestedBy || '有人'} 申請)</span>`;
      if (isAdminOrTop) {
          pauseBtnHtml = `<button class="action-btn" onclick="approvePause('${activeProj.id}')" style="margin-left:8px; background:var(--success); color:#fff; border:none; padding:4px 10px; width:auto; display:inline-block; font-weight:bold;">同意恢復</button><button class="action-btn" onclick="rejectPause('${activeProj.id}')" style="margin-left:4px; padding:4px 10px; width:auto; display:inline-block; font-weight:bold;">退回</button>`;
      }
  } else if (activeProj.status === 'paused') {
      statusBadge = `<span class="pill pill-danger" style="margin-left:8px; white-space:nowrap;">🛑 專案已暫停</span>`;
      if (isAdminOrTop) {
          pauseBtnHtml = `<button class="action-btn" onclick="resumeProject('${activeProj.id}')" style="margin-left:8px; background:var(--success); color:#fff; border:none; padding:4px 10px; width:auto; display:inline-block; font-weight:bold;">▶️ 恢復執行</button>`;
      } else if (canOperateProject) {
          pauseBtnHtml = `<button class="action-btn" onclick="openResumeModal('${activeProj.id}')" style="margin-left:8px; border-color:var(--success); color:var(--success); padding:4px 10px; width:auto; display:inline-block; font-weight:bold;">▶️ 申請恢復</button>`;
      }
  } else {
      if (canOperateProject) {
          pauseBtnHtml = `<button class="action-btn" onclick="openPauseModal('${activeProj.id}')" style="margin-left:8px; border-color:var(--danger); color:var(--danger); padding:4px 10px; width:auto; display:inline-block; font-weight:bold;">⏸️ 申請暫停</button>`;
      }
  }
  
  let canDeleteProj = (isProjOwner && inGracePeriod) || (isGlobalAdmin && isEditMode);
  let inlineDelBtn = canDeleteProj ? `<button class="action-btn danger" onclick="deleteCurrentProject()" style="padding:2px 8px; font-size:12px; margin-left:4px; font-weight:bold;">🗑️ 刪除專案</button>` : '';
  // 🌟 判斷是否為「已審核通過且生效」的協作專案
  const isApprovedCollabProject = (activeProj.status === 'active') && 
                                  (activeProj.approvalConfig?.isApplyCollab === true);

  // 🌟 改為純圖示「👥」：只要是已生效協作專案，相關人員皆可點擊查看名單
  let collabManageBtn = isApprovedCollabProject
    ? `<button class="action-btn" onclick="openCollaboratorsModal('${activeProj.id}')" style="margin-left:8px; border-color:#3b82f6; color:#2563eb; font-weight:bold; padding:2px 6px;" title="查看/管理協作成員">👥</button>`
    : '';

  // 🌟 若專案處於回收筒，顯示「已刪除標籤」、「復原專案」按鈕與「徹底銷毀」按鈕
  let trashActionHtml = "";
  if (activeProj.isDeleted) {
    trashActionHtml = `
      <span class="pill pill-danger" style="margin-left:8px;">🗑️ 已移至回收筒 (${activeProj.deletedAt || ''})</span>
      <button class="action-btn" onclick="restoreProject('${activeProj.id}')" style="margin-left:8px; background:#10b981; color:#fff; border:none; padding:3px 10px; font-weight:bold; cursor:pointer;">♻️ 復原此專案</button>
      <button class="action-btn danger" onclick="purgeProjectPermanently('${activeProj.id}')" style="margin-left:4px; padding:3px 10px; font-weight:bold; cursor:pointer;">🔥 徹底抹除</button>
    `;
  }

  const currentTitleEl = document.getElementById("current-gantt-title");
  if (currentTitleEl) currentTitleEl.innerHTML = `
      <span style="color:#0f172a; font-weight:700;">專案：</span>${titleDisplayName} 
      <span style="display:inline-flex; flex-wrap:wrap; align-items:center; gap:4px; margin-top:2px;">
          ${procureViewBadge} ${viewOnlyBadge} ${statusBadge} ${resubmitBtnHtml} ${trashActionHtml} ${graceBadge} ${approvalLogBtn} ${collabManageBtn} ${pauseBtnHtml} ${editProjBtn} ${inlineDelBtn}
      </span>
  `;
  
  // 🌟 嚴格控制：只有開案者或系統管理員可以看見新增細項/子專案按鈕
  const btnProjectAddTask = document.getElementById("btn-project-add-task");
  const btnProjectAddSubProject = document.getElementById("btn-project-add-subproject");
  const delProjBtn = document.getElementById("btn-project-del"); 

  if (btnProjectAddTask) {
    btnProjectAddTask.style.display = canOperateProject ? "inline-block" : "none";
    btnProjectAddTask.innerText = "➕ 新增細項";
  }
  if (btnProjectAddSubProject) {
    btnProjectAddSubProject.style.display = canOperateProject ? "inline-block" : "none";
    btnProjectAddSubProject.removeAttribute("onclick");
    btnProjectAddSubProject.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.openAddSubProjectModal();
    };
  }
  if (delProjBtn) {
    delProjBtn.style.display = canDeleteProj ? "inline-block" : "none";
  }

  const leftBody = document.getElementById("gantt-left-body");
  const listBody = document.getElementById("project-list-tbody");
  if(leftBody) leftBody.innerHTML = ""; 
  if(listBody) listBody.innerHTML = "";

  if (!window.collapsedSubProjects) window.collapsedSubProjects = {};
  
  window.isSubProjCollapsed = (projId, subProjName) => {
      const key = `${projId}_${subProjName}`;
      if (window.collapsedSubProjects[key] === undefined) window.collapsedSubProjects[key] = true;
      return window.collapsedSubProjects[key];
  };
  window.toggleSubProject = (projId, subProjName) => {
      const key = `${projId}_${subProjName}`;
      window.collapsedSubProjects[key] = !window.collapsedSubProjects[key]; 
      renderProjects(); 
  };

  const renderList = [];
  const subProjMap = {};
  const handledGroups = new Set();

  // 🌟 第一個 forEach：建立 subProjMap
  (activeProj.tasks || []).forEach((task) => {
      if (task.name && task.name.includes("[系統通知]")) return;
      const realIndex = task._rawIndex !== undefined ? task._rawIndex : 0; // 👈 取得真實索引

      if (task.isSubProjectTask && task.parentSubProject) {
          if (!subProjMap[task.parentSubProject]) {
              subProjMap[task.parentSubProject] = {
                  isGroupHeader: true,
                  parentSubProject: task.parentSubProject,
                  tasks: [],
                  originalIndexes: [],
                  start: "9999-12-31",
                  end: "0000-01-01",
                  isCompleted: true,
                  assigneeName: task.assigneeName || '原負責人'
              };
          }
          const group = subProjMap[task.parentSubProject];
          group.tasks.push(task);
          group.originalIndexes.push(realIndex); // 👈 存入真實索引
          
          if (task.start && task.start !== "尚未建立細項" && task.start < group.start) group.start = task.start;
          if (task.end && task.end !== "尚未建立細項" && task.end > group.end) group.end = task.end;
          if (!task.isCompleted) group.isCompleted = false;
      }
  });

  // 🌟 第二個 forEach：推入 renderList
  (activeProj.tasks || []).forEach((task) => {
      if (task.name && task.name.includes("[系統通知]")) return;
      const realIndex = task._rawIndex !== undefined ? task._rawIndex : 0; // 👈 取得真實索引

      if (task.isSubProjectTask && task.parentSubProject) {
          if (!handledGroups.has(task.parentSubProject)) {
              handledGroups.add(task.parentSubProject);
              const group = subProjMap[task.parentSubProject];

              // 🌟 1. 檢查子專案內是否有「簽核送審」前置關卡
              const approvalTask = group.tasks.find(t => 
                t.name && (t.name.includes("簽核送審") || t.name.includes("簽核流程"))
              );
              const isApprovalDone = approvalTask ? (approvalTask.isCompleted === true || (approvalTask.progress || 0) >= 100) : true;

              // 🌟 2. 過濾出實質細項（排除系統通知、未建立佔位列，且強制排除「簽核送審」）
              const validTasks = group.tasks.filter(t => 
                t.name && 
                !t.name.includes("[系統通知]") && 
                !t.name.includes("尚未建立細項") && 
                !t.name.includes("簽核送審") &&
                !t.name.includes("簽核流程")
              );

              // 🌟 3. 核心判斷：若簽核送審尚未達 100%，採購實質進度尚未啟動，直接歸 0%
              if (approvalTask && !isApprovalDone) {
                group.progress = 0;
                group.isCompleted = false;
              } else if (validTasks.length === 0) {
                // 若只有簽核送審，尚無後續採購細項，進度保持 0%
                group.progress = 0;
                group.isCompleted = false;
              } else {
                let totalWeightedProgress = 0;
                let totalWorkDays = 0;
                let simpleProgressSum = 0;

                validTasks.forEach(t => {
                  const prog = Math.min(100, Math.max(0, parseInt(t.progress) || 0));
                  simpleProgressSum += prog;

                  const s = t.start || getTodayStr();
                  const e = t.end || s;
                  const days = (typeof getWorkingDays === 'function') ? getWorkingDays(s, e) : 1;

                  totalWorkDays += days;
                  totalWeightedProgress += (prog * days);
                });

                // 依實質採購細項之工作天數加權計算
                if (totalWorkDays > 0) {
                  group.progress = Math.round(totalWeightedProgress / totalWorkDays);
                } else {
                  group.progress = Math.round(simpleProgressSum / validTasks.length);
                }

                // 防呆：只要實質細項中還有未完成者，母列最多只顯示 99%
                const isAllActuallyDone = validTasks.every(t => t.isCompleted === true || t.progress >= 100);
                if (isAllActuallyDone) {
                  group.progress = 100;
                  group.isCompleted = true;
                } else if (group.progress >= 100) {
                  group.progress = 99;
                  group.isCompleted = false;
                }
              }

              if (validTasks.length === 0) {
                group.progress = 0;
              } else {
                let totalWeightedProgress = 0;
                let totalWorkDays = 0;
                let simpleProgressSum = 0;

                validTasks.forEach(t => {
                  const prog = Math.min(100, Math.max(0, parseInt(t.progress) || 0));
                  simpleProgressSum += prog;

                  // 計算該細項的實質工作天數（至少 1 天）
                  const s = t.start || getTodayStr();
                  const e = t.end || s;
                  const days = (typeof getWorkingDays === 'function') ? getWorkingDays(s, e) : 1;

                  totalWorkDays += days;
                  totalWeightedProgress += (prog * days);
                });

                // 🌟 2. 優先採用「工期天數加權」；若天數異常則回退至「純細項平均」
                if (totalWorkDays > 0) {
                  group.progress = Math.round(totalWeightedProgress / totalWorkDays);
                } else {
                  group.progress = Math.round(simpleProgressSum / validTasks.length);
                }

                // 🌟 3. 極限防呆：只要還有細項未 100% 完成，母列進度上限為 99%，絕不能提前顯示 100%
                const isAllActuallyDone = validTasks.every(t => t.isCompleted === true || t.progress >= 100);
                if (isAllActuallyDone) {
                  group.progress = 100;
                  group.isCompleted = true;
                } else if (group.progress >= 100) {
                  group.progress = 99;
                  group.isCompleted = false;
                }
              }
              
              if(group.start === "9999-12-31") group.start = getTodayStr();
              if(group.end === "0000-01-01") group.end = getTodayStr();

              renderList.push(group); 
              
              const isCollapsed = window.isSubProjCollapsed(activeProj.id, task.parentSubProject);
              if (!isCollapsed) {
                  group.tasks.forEach((t, i) => {
                      renderList.push({ ...t, originalIndex: group.originalIndexes[i], isChild: true });
                  });
              }
          }
      } else {
          renderList.push({ ...task, originalIndex: realIndex }); // 👈 存入真實索引
      }
  });

  const ganttTasks = [];
  renderList.forEach((item, displayIndex) => {
      if (item.isGroupHeader) {
          const isCollapsed = window.isSubProjCollapsed(activeProj.id, item.parentSubProject);
          const chevron = isCollapsed ? '▶' : '▼';
          const workDays = getWorkingDays(item.start, item.end);
          
          ganttTasks.push({ 
              id: `g_${displayIndex}`,
              name: `📦 ${item.parentSubProject}`, 
              start: item.start, 
              end: item.end, 
              progress: item.progress, 
              custom_class: item.isCompleted ? 'bar-success' : 'bar-warning' 
          });

          const sDate = new Date((item.start || getTodayStr()).replace(/-/g, '/'));
          const eDate = new Date((item.end || getTodayStr()).replace(/-/g, '/'));
          const sMonth = !isNaN(sDate.getMonth()) ? sDate.getMonth() + 1 : '-';
          const sDay = !isNaN(sDate.getDate()) ? sDate.getDate() : '-';
          const eMonth = !isNaN(eDate.getMonth()) ? eDate.getMonth() + 1 : '-';
          const eDay = !isNaN(eDate.getDate()) ? eDate.getDate() : '-';

          // 🌟 權限判定：必須是系統管理員、主專案開案者，或是「該子專案的負責人」才有權限操作
          const subProjAssigneeId = item.tasks && item.tasks.length > 0 ? item.tasks[0].assigneeId : null;
          const isMySubProject = (subProjAssigneeId === auth.currentUser.uid);
          const isTopOrAdmin = (isGlobalAdmin || currentUserData.role === 'top_manager');
          const canOperateThisSubProj = isTopOrAdmin ? true : (isOtherProcureViewer ? false : (isProjOwner || isMySubProject));
          // 🌟 1. 【➕】無底色按鈕，靠右對齊放於名稱欄尾端
          const addSubTaskBtn = canOperateThisSubProj
            ? `<button type="button" onclick="event.stopPropagation(); openAddSubTaskToSubProjModal('${activeProj.id}', '${item.parentSubProject}')" 
                       style="margin-left:auto; background:transparent; border:none; font-size:14px; cursor:pointer; padding:2px 6px; line-height:1;" 
                       title="追加細項">➕</button>`
            : '';

          // 🌟 2. 【✏️】與【🗑️】移至 % 數後面的操作欄 (col-act)
          const subProjActBtns = canOperateThisSubProj
            ? `<div style="display:inline-flex; align-items:center; gap:3px;" onclick="event.stopPropagation();">
                 <button type="button" class="action-btn" onclick="openEditSubProjectModal('${activeProj.id}', '${item.parentSubProject}')" style="padding:2px 5px; font-size:10px;" title="編輯子專案名稱與負責人">✏️</button>
                 <button type="button" class="action-btn danger" onclick="deleteEntireSubProject('${activeProj.id}', '${item.parentSubProject}')" style="padding:2px 5px; font-size:10px;" title="刪除整個子專案與所有細項">🗑️</button>
               </div>`
            : '';

          const row = document.createElement("div"); 
          row.className = "gantt-row";
          row.style.backgroundColor = "#fffbeb";
          row.innerHTML = `
              <div class="col-name" style="cursor:pointer; font-weight:bold; color:#d97706; flex:1.8; display:flex; align-items:center;" onclick="window.toggleSubProject('${activeProj.id}', '${item.parentSubProject}')">
                  <span>📦 ${item.parentSubProject}</span>
                  <span style="margin-left: 8px; font-size: 11px;">${chevron}</span>
                  ${addSubTaskBtn}
              </div>
              <div class="col-expected-date" style="font-size:12px; line-height: 1.2;"><span>${sMonth}/${sDay}</span><span style="color: #c2410c; font-weight: 600;">${eMonth}/${eDay}</span></div>
              <div class="col-date" style="color: #64748b;"><span>${workDays} 天</span></div>
              <div class="col-prog"><span style="font-weight:bold;">${item.progress}%</span></div>
              <div class="col-act">${subProjActBtns}</div>
              <div class="col-owner" title="${item.assigneeName}">${item.assigneeName}</div>
          `;
          if(leftBody) leftBody.appendChild(row);
          
          if (listBody) {
              const tr = document.createElement("tr");
              tr.style.backgroundColor = "#fffbeb";
              tr.innerHTML = `
                  <td style="padding:8px 4px; font-weight:bold; color:#d97706; cursor:pointer;" colspan="4" onclick="window.toggleSubProject('${activeProj.id}', '${item.parentSubProject}')">
                      <div style="display:inline-flex; align-items:center;">
                          <span>📦 ${item.parentSubProject} (總進度: ${item.progress}%)</span>
                          <span style="margin-left: 8px; font-size: 11px;">${chevron}</span>
                      </div>
                  </td>
              `;
              listBody.appendChild(tr);
          }
      } else {
          const task = item;
          const index = item.originalIndex;
          try {
            const currentProgress = task.progress || 0;
            const safeStart = task.start || getTodayStr();
            const safeEnd = task.end || getTodayStr();
            const workDays = getWorkingDays(safeStart, safeEnd);
            
            ganttTasks.push({ 
              id: `t_${index}`, 
              name: task.name || '未命名任務', 
              start: safeStart, 
              end: safeEnd, 
              progress: currentProgress, 
              custom_class: task.isCompleted ? 'bar-success' : (activeProj.color || 'bar-primary')
            });

            const taskAssigneeId = task.assigneeId || activeProj.ownerId;
            let taskAssigneeName = task.assigneeName || activeProj.ownerName || '原負責人';
            
            if (task.isPendingAcceptance) taskAssigneeName = `⏳ ${taskAssigneeName}(待同意)`;
            const isMyTask = (auth.currentUser.uid === taskAssigneeId);

            let taskCreatedTime = Date.now();
            if (task.createdAt) {
                taskCreatedTime = typeof task.createdAt.toMillis === 'function' ? task.createdAt.toMillis() : task.createdAt;
            } else if (activeProj.createdAt) {
                taskCreatedTime = typeof activeProj.createdAt.toMillis === 'function' ? activeProj.createdAt.toMillis() : Date.now();
            }

            // 🌟 判定是否屬於「採購子專案」
            const isProcureSubProject = (activeProj.tasks || []).some(t => 
              t.isSubProjectTask && t.parentSubProject === task.parentSubProject && t.name?.includes("簽核送審")
            );

            let isTaskInGrace = true;
            let canEditTask = false;

            if (task.isSubProjectTask && isProcureSubProject) {
              if (task.name?.includes("簽核送審")) {
                // 簽核送審本身：維持開案 7 天內，開案者或管理員可編輯
                isTaskInGrace = ((Date.now() - taskCreatedTime) / (1000 * 60 * 60 * 24)) <= 7;
                canEditTask = (isGlobalAdmin && isEditMode) || (isProjOwner && isTaskInGrace);
              } else {
                // 採購後續細項：只有被指派的採購人員 (或管理員) 享有 15 天修改期
                const baseTime = task.procureApprovedAt || taskCreatedTime;
                isTaskInGrace = ((Date.now() - baseTime) / (1000 * 60 * 60 * 24)) <= 15;
                canEditTask = (isGlobalAdmin && isEditMode) || (isMyTask && isTaskInGrace);
              }
            } else {
              // 一般任務或一般子專案細項：維持原本 7 天限制
              isTaskInGrace = ((Date.now() - taskCreatedTime) / (1000 * 60 * 60 * 24)) <= 7;
              canEditTask = (isGlobalAdmin && isEditMode) || ((isProjOwner || isMyTask) && isTaskInGrace);
            }

            // 🌟 判定是否為採購專屬的「簽核送審」細項
            const isProcureApprovalTask = task.isSubProjectTask && task.name?.includes("簽核送審");

            // 🌟 核心權限分流：
            // 若為「簽核送審」：強制只有被指派的採購人員 (isMyTask) 或 管理員 (isGlobalAdmin) 可以填寫 % 數
            // 其他一般細項：維持原本 (管理員、開案者、指派同仁皆可)
            let canOperateThisTask = false;
            if (isProcureApprovalTask) {
                canOperateThisTask = (isGlobalAdmin || isMyTask);
            } else {
                canOperateThisTask = (isGlobalAdmin || isProjOwner || isMyTask);
            }

            const isProjectPaused = activeProj.status === 'paused' || activeProj.status === 'pause_requested' || activeProj.status === 'pending_approval';
            const isInputLocked = task.isCompleted || !canOperateThisTask || isProjectPaused;
            
            let editHtml = canEditTask ? `
              <div style="display:inline-flex; align-items:center; gap:2px; margin-left:auto; flex-shrink:0;">
                <button type="button" class="btn-sort" onclick="moveActiveProjectTask('${activeProj.id}', ${index}, -1)" title="上移">↑</button>
                <button type="button" class="btn-sort" onclick="moveActiveProjectTask('${activeProj.id}', ${index}, 1)" title="下移">↓</button>
                <button class="action-btn" onclick="openGeneralEdit('task', '${activeProj.id}', ${index})" style="padding:2px 5px; font-size:10px;" title="編輯細項">✏️</button>
                <button class="action-btn danger" onclick="deleteActiveProjectTask('${activeProj.id}', ${index})" style="padding:2px 5px; font-size:10px;" title="刪除此細項">🗑️</button>
              </div>` : '';

            const sDate = new Date(safeStart.replace(/-/g, '/'));
            const eDate = new Date(safeEnd.replace(/-/g, '/'));
            const sMonth = !isNaN(sDate.getMonth()) ? sDate.getMonth() + 1 : '-';
            const sDay = !isNaN(sDate.getDate()) ? sDate.getDate() : '-';
            const eMonth = !isNaN(eDate.getMonth()) ? eDate.getMonth() + 1 : '-';
            const eDay = !isNaN(eDate.getDate()) ? eDate.getDate() : '-';

            const expectedDateHtml = `<div class="col-expected-date" style="line-height: 1.2;"><span>${sMonth}/${sDay}</span><span style="color: #c2410c; font-weight: 600;">${eMonth}/${eDay}</span></div>`;

            // 🌟 1. 進度數字顏色分流：未 100% 黑色、Delay 紅色、100% 綠色
            const isTaskDelay = !task.isCompleted && (todayStr > safeEnd);
            let numColor = '#0f172a'; // 預設未 100% 為黑色

            if (task.isCompleted || currentProgress >= 100) {
              numColor = 'var(--success)'; // 100% 綠色
            } else if (isTaskDelay) {
              numColor = 'var(--danger)'; // Delay 紅色
            }

            const progressInputStyle = `width:46px; padding:2px 0px; text-align:center; height:24px; font-weight:bold; color:${numColor};`;

            // 🌟 2. 按鈕樣式分流：完成為綠色且變透 (opacity: 0.4)，確認保持黑色
            let confirmBtnStyle = '';
            if (task.isCompleted) {
              confirmBtnStyle = 'color: var(--success) !important; border-color: var(--success) !important; opacity: 0.4; cursor: not-allowed; font-weight: bold;';
            } else {
              confirmBtnStyle = isInputLocked 
                ? 'color: #0f172a !important; opacity: 0.4; cursor: not-allowed;' 
                : 'color: #0f172a !important; cursor: pointer;';
            }

            let displayName = task.name || '未命名任務';
            if (item.isChild && task.parentSubProject) {
                displayName = displayName.replace(`[${task.parentSubProject}] `, '').trim();
                if (!displayName) displayName = '尚未命名細項'; // 🌟 防呆：避免名稱空白無字
            }
            const nameIndent = item.isChild ? 'padding-left: 22px; color: var(--text-muted);' : '';

            // 🌟 1. 計算門檻：管理員 (admin) 允許倒退 (從 0 起跳)，一般人員維持原門檻
            const isAdminUser = (currentUserData.role === 'admin');
            const minAllowedProg = isAdminUser 
              ? 0 
              : (currentProgress > 0 ? Math.min(100, currentProgress + 1) : 0);

            // 🌟 若為鎖定/唯讀狀態，徹底移除滾輪與按鍵事件，並阻斷指針事件
            const wheelAndKeyEvents = isInputLocked ? '' : `
              onkeydown="handleProgressKeyLoop(event, this, ${minAllowedProg})"
              onwheel="event.preventDefault(); handleProgressKeyLoop({key: event.deltaY < 0 ? 'ArrowUp' : 'ArrowDown', preventDefault: ()=>{}, stopPropagation: ()=>{}}, this, ${minAllowedProg})"
              oninput="handleProgressInputLimit(this, ${minAllowedProg})"
              onblur="handleProgressBlurLimit(this, ${minAllowedProg})"
            `;

            const lockedStyle = isInputLocked ? 'cursor: not-allowed; pointer-events: none; background: #f8fafc;' : '';

            const row = document.createElement("div"); 
            row.className = "gantt-row";
            row.innerHTML = `
              <div class="col-name" title="${task.name || '未命名任務'}" style="${nameIndent}"><span style="overflow:hidden; text-overflow:ellipsis;">${displayName}</span>${editHtml}</div>${expectedDateHtml}
              <div class="col-date" style="color: #64748b;"><span>${workDays} 天</span></div>
              <div class="col-prog">
                <input type="number" 
                       value="${currentProgress}" 
                       id="prog_input_${index}" 
                       ${isInputLocked ? 'disabled readonly' : ''} 
                       style="${progressInputStyle} ${lockedStyle}"
                       ${wheelAndKeyEvents}>
                <span style="font-weight:bold; margin-left:2px; color:${numColor};">%</span>
              </div>
              <div class="col-act"><button class="action-btn btn-sm" ${isInputLocked ? 'disabled' : ''} style="${confirmBtnStyle}" onclick="confirmProgress('${activeProj.id}',${index}, '${safeEnd}')">${task.isCompleted ? '完成' : '確認'}</button></div>
              <div class="col-owner" title="${taskAssigneeName}">${taskAssigneeName}</div>
            `;
            if(leftBody) leftBody.appendChild(row);
            
            if (listBody) {
              let historyHtml = '';
              const historyList = task.history || [];
              if (historyList.length > 0) {
                const sortedHistory = [...historyList].sort((a, b) => {
                    let timeA = (a.timestamp && typeof a.timestamp === 'string') ? new Date(a.timestamp.replace(/-/g, '/')).getTime() : 0;
                    let timeB = (b.timestamp && typeof b.timestamp === 'string') ? new Date(b.timestamp.replace(/-/g, '/')).getTime() : 0;
                    return timeB - timeA;
                });
                
                historyHtml = `<div style="max-height: 180px; overflow-y: auto; padding-right: 2px;">` + 
                  `<table style="width:100%; table-layout:fixed; border-collapse:collapse; margin:0; background:transparent;"><colgroup><col style="width:22%;"><col style="width:78%;"></colgroup><tbody>` +
                  sortedHistory.map((h, i) => {
                     let histTimeMs = (h.timestamp && typeof h.timestamp === 'string') ? new Date(h.timestamp.replace(/-/g, '/')).getTime() : NaN;
                     let isHistWithin2Days = !isNaN(histTimeMs) && (Date.now() - histTimeMs) <= (2 * 24 * 60 * 60 * 1000);
                     let hasContent = (h.delayReason && h.delayReason.trim() !== "") || 
                                      (h.remark && h.remark.trim() !== "" && h.remark !== '專案建立' && h.remark !== '追加任務細項');

                     let canEditThisHist = canOperateThisTask && isHistWithin2Days && hasContent;
                     let rowEditBtn = canEditThisHist ? `<button class="action-btn" style="padding:1px 4px; font-size:10px; margin-left:6px;" onclick="openEditRemarkModal('${activeProj.id}', ${index}, '${h.timestamp}')">✏️ 修改</button>` : '';

                     let contentText = '';
                     if (h.type === 'complete' && h.delayReason) {
                         contentText = `<span class="pill pill-danger">Delay: ${h.delayReason}</span>`;
                     } else if (h.remark && h.remark !== '專案建立' && h.remark !== '追加任務細項' && h.remark !== '子專案指派建立' && h.remark !== '建立空子專案' && h.remark !== '追加空子專案') {
                         contentText = `<span style="color: var(--text-muted);">${h.remark}</span>`;
                     } else {
                         contentText = `<span style="color: #cbd5e1;">${h.remark || '-'}</span>`;
                     }

                     const borderStyle = i === sortedHistory.length - 1 ? "" : "border-bottom:1px dashed var(--border-light);";
                     return `<tr style="${borderStyle}">
                               <td style="padding: 6px 2px 6px 0; vertical-align: top;">
                                 <span style="color:var(--primary); font-weight:600; font-size:11px; white-space:nowrap;">[ ${h.timestamp || '-'} ]</span>
                                 <div style="margin-top:1px; font-size:10.5px; color:#64748b; white-space:nowrap;">歷時 <b>${h.daysPassed || 0}</b> 工作天</div>
                               </td>
                               <td style="padding: 6px 0 6px 4px; vertical-align: top; word-break: break-all;">
                                 <div style="display:flex; align-items:center; flex-wrap:wrap; margin-bottom:2px;">
                                   <span>${contentText}</span>
                                   ${rowEditBtn}
                                 </div>
                               </td>
                             </tr>`;
                  }).join('') + `</tbody></table></div>`;
              } else {
                historyHtml = `<div style="padding: 6px 0; color:var(--text-muted);">尚無紀錄</div>`;
              }

              const statusHtml = task.isCompleted ? `<span class="pill pill-success" style="padding:4px 8px;">已完成</span>` : `<span style="font-weight:bold;">進度: ${task.progress || 0}%</span>`;

              const tr = document.createElement("tr");
              tr.innerHTML = `
                <td style="vertical-align: top; padding: 8px 4px; ${nameIndent}"><strong>${displayName}</strong></td>
                <td style="vertical-align: top; padding: 8px 4px; width: 90px;">${taskAssigneeName}</td>
                <td style="vertical-align: top; padding: 8px 4px; width: 100px;">${statusHtml}</td>
                <td style="padding: 6px 4px; vertical-align: top;">
                    ${historyHtml}
                </td>`;
              listBody.appendChild(tr);
            }
          } catch (e) {
            console.error("渲染任務細項時發生錯誤:", e, task);
          }
      }
  });
  // 🌟 關鍵補上：在進入專案、畫完所有「任務細項排程」後，立刻計算寬度並顯示上方捲軸與綁定中鍵平移！
  setTimeout(() => {
    if (typeof window.updateNameScrollbars === 'function') {
      window.updateNameScrollbars();
    }
  }, 60);

  if (ganttTasks.length > 0) {
    const chartContainer = document.getElementById("gantt-chart-container");
    if(chartContainer) {
      chartContainer.className = "gantt-right-panel"; 
      chartContainer.innerHTML = '<div id="gantt-chart"></div>';
      setTimeout(() => {
        if (document.getElementById("tab-projects").style.display === "none") return;
        ganttInstance = new Gantt("#gantt-chart", ganttTasks, { 
          view_mode: 'Day', 
          language: 'zh', 
          header_height: 50, 
          bar_height: 20, 
          padding: 18, 
          readonly: true 
        });
        patchGanttVisuals(ganttInstance, '#gantt-chart-container', activeProj);
        scrollToTodayMinus2Days(ganttInstance, '#gantt-chart-container'); 
      }, 100); 
    }
  }

  // 暫停紀錄
  const pauseRecordsContainer = document.getElementById("project-pause-records");
  if (pauseRecordsContainer) {
      if (activeProj.pauseHistory && activeProj.pauseHistory.length > 0) {
          pauseRecordsContainer.style.display = "block";
          let histHtml = `<div class="panel-head"><span>🛑 專案暫停/恢復紀錄</span></div>
                         <div class="table-responsive"><table style="width:100%;">
                         <thead>
                             <tr><th style="width:20%">暫停起始日</th><th style="width:20%">恢復日期</th><th style="width:15%">暫停天數</th><th style="width:45%">暫停原因</th></tr>
                         </thead><tbody>`;
          let reversedHistory = [...activeProj.pauseHistory].reverse();
          reversedHistory.forEach(h => {
              let endStr = h.end ? h.end : '<span class="pill pill-danger" style="margin:0; padding:4px 8px;">🛑 暫停中</span>';
              let daysStr = h.days !== undefined ? `<strong style="color:var(--danger)">${h.days} 天</strong>` : '-';
              histHtml += `<tr>
                            <td>${h.start}</td>
                            <td>${endStr}</td>
                            <td>${daysStr}</td>
                            <td style="color:var(--text-muted); word-break:break-all;">${h.reason || ''}</td>
                           </tr>`;
          });
          histHtml += `</tbody></table></div>`;
          pauseRecordsContainer.innerHTML = histHtml;
      } else {
          pauseRecordsContainer.style.display = "none";
      }
  }
}
window.moveActiveProjectTask = async (projId, index, direction) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj || !proj.tasks) return;
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= proj.tasks.length) return;

  const tasks = [...proj.tasks];
  const temp = tasks[index];
  tasks[index] = tasks[targetIndex];
  tasks[targetIndex] = temp;

  await updateDoc(doc(db, "projects", projId), { tasks });
};

window.deleteActiveProjectTask = async (projId, index) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj || !proj.tasks || !proj.tasks[index]) return;

  const task = proj.tasks[index];
  const isProjOwner = (proj.ownerId === auth.currentUser.uid);
  const isMyTask = (auth.currentUser.uid === task.assigneeId);
  const isGlobalAdmin = (currentUserData.role === 'admin' || currentUserData.canEdit);

  // 1. 寬限期與權限驗證
  let taskCreatedTime = task.createdAt || (proj.createdAt && typeof proj.createdAt.toMillis === 'function' ? proj.createdAt.toMillis() : Date.now());
  let isTaskInGrace = true;
  if (task.isSubProjectTask && !task.name.includes("簽核流程")) {
    isTaskInGrace = task.datesSetAt ? (((Date.now() - task.datesSetAt) / (1000 * 60 * 60 * 24)) <= 14) : true;
  } else {
    isTaskInGrace = ((Date.now() - taskCreatedTime) / (1000 * 60 * 60 * 24)) <= 7;
  }

  if (!isGlobalAdmin && !((isProjOwner || isMyTask) && isTaskInGrace)) {
    return alert("⚠️ 此細項已超過編輯期限，請聯繫管理員協助處理！");
  }

  const taskName = task.name || "未命名任務";
  if (!confirm(`確定要刪除任務細項「${taskName}」嗎？`)) return;

  // 2. 移除指定細項
  const tasks = [...proj.tasks];
  tasks.splice(index, 1);

  // 3. 檢查剩餘的實質任務（排除系統通知）
  const realRemainingTasks = tasks.filter(t => !t.name?.includes("[系統通知]"));

  // 4. 關鍵防護：檢查是否有「任何歷史進度」或「100% 結案」或「子專案」
  const hasAnyProgressOrDone = proj.tasks.some(t => {
    if (t.name?.includes("[系統通知]")) return false;
    const prog = t.progress || 0;
    const isDone = t.isCompleted === true;
    const hasHistory = Array.isArray(t.history) && t.history.some(h => h.type === 'update' || h.type === 'complete');
    return prog > 0 || isDone || hasHistory;
  });

  const hasRemainingSubProject = realRemainingTasks.some(t => t.isSubProjectTask);

  // 🌟 5. 只有在「真正零細項、零子專案」且「從未有過任何進度」的純草稿狀態，才引導刪除主專案
  if (realRemainingTasks.length === 0 && !hasRemainingSubProject) {
    if (!hasAnyProgressOrDone) {
      if (confirm("⚠️ 專案內已無任何細項或子專案，且從未開始執行。\n是否要連同「整個主專案」一起刪除？\n\n(按【確定】刪除主專案；按【取消】則保留空白專案主檔)")) {
        await deleteDoc(doc(db, "projects", projId));
        selectedProjectId = 'SUMMARY';
        alert("🗑️ 專案已完全刪除！");
        renderProjects();
        return;
      }
    } else {
      alert("ℹ️ 該細項已刪除。因專案內曾有歷史執行進度或結案紀錄，系統已為您保留專案主檔！");
    }
  }

  // 6. 更新資料庫細項清單
  await updateDoc(doc(db, "projects", projId), { tasks });
  alert("✅ 細項已刪除！");
  renderProjects();
};

window.openAddProjectTaskModal = () => {
  const proj = allProjectsData.find(p => p.id === selectedProjectId);
  if (!proj) return;
  const hasCollab = (proj.collaborators && proj.collaborators.length > 0);
  
  document.getElementById("project-task-modal-title").innerText = hasCollab ? "➕ 協作細項" : "➕ 新增細項";
  document.getElementById("project-task-modal-hint").innerText = hasCollab 
    ? "* 送出後，此細項負責人將自動設定為您的帳號。" 
    : "* 新增後自動加入目前專案中。";

  document.getElementById("add-task-name").value = "";
  document.getElementById("add-task-start").value = "";
  document.getElementById("add-task-days").value = "1";
  document.getElementById("add-task-end").value = "";
  document.getElementById("project-task-modal").classList.add("active");
};

window.closeAddProjectTaskModal = () => {
  document.getElementById("project-task-modal").classList.remove("active");
};

window.submitAddProjectTask = async () => {
  const name = document.getElementById("add-task-name").value.trim();
  const start = document.getElementById("add-task-start").value;
  const end = document.getElementById("add-task-end").value;

  if (!name || !start || !end) return alert("任務細項欄位不可有空白！");
  if (start > end) return alert("起始日不可大於結束日！");

  const proj = allProjectsData.find(p => p.id === selectedProjectId);
  if (!proj) return alert("找不到目前專案！");

  const todayStr = getTodayStr();
  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  let passedDays = 0;
  if (todayStr >= start) passedDays = getWorkingDays(start, todayStr);

  const newTask = {
    name,
    start,
    end,
    progress: 0,
    isCompleted: false,
    completedAt: null,
    delayReason: "",
    lastUpdatedAt: ts,
    reportedCompleted: false,
    assigneeId: auth.currentUser.uid,
    assigneeName: currentUserData.name || auth.currentUser.email.split('@')[0],
    createdAt: Date.now(), 
    isPendingAcceptance: false,
    history: [{ timestamp: ts, progress: 0, type: 'create', daysPassed: passedDays, delayReason: '', remark: '追加任務細項' }]
  };

  const updatedTasks = [...proj.tasks, newTask];
  
  // 🌟 核心修復：新增任務後，自動依時間排序插到正確順序
  updatedTasks.sort((a, b) => {
    if (a.name && a.name.includes("[系統通知]")) return -1;
    if (b.name && b.name.includes("[系統通知]")) return 1;
    return (a.start || "").localeCompare(b.start || "");
  });

  await updateDoc(doc(db, "projects", proj.id), { tasks: updatedTasks });
  closeAddProjectTaskModal();
  alert("🎉 任務細項追加成功！專案已正式移入您的【未完成】清單。");
  
  // 🌟 自動切換至未完成檢視並鎖定該專案
  setProjectFilter('ongoing');
  selectProject(proj.id);
};

let resolveDelayPrompt = null;
window.openCustomPrompt = (title, label, isRequired, defaultValue = "") => {
    return new Promise((resolve) => {
        document.getElementById('delay-reason-title').innerText = title;
        document.getElementById('delay-reason-label').innerText = label;
        
        const inputElem = document.getElementById('delay-reason-input');
        inputElem.value = defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : "";
        
        inputElem.dataset.required = isRequired;
        inputElem.placeholder = isRequired ? "請輸入原因 (必填)..." : "請輸入備註 (選填)...";
        
        document.getElementById('delay-reason-modal').classList.add('active');
        
        setTimeout(() => {
            inputElem.focus();
        }, 50);
        
        resolveDelayPrompt = resolve;
    });
};

window.closeDelayModal = () => {
  document.getElementById('delay-reason-modal').classList.remove('active');
  if (resolveDelayPrompt) resolveDelayPrompt(null);
};

window.submitDelayReason = () => {
  const val = document.getElementById('delay-reason-input').value.trim();
  const isReq = document.getElementById('delay-reason-input').dataset.required === 'true';
  if (isReq && !val) return alert("此為必填欄位，請務必填寫原因！");
  
  document.getElementById('delay-reason-modal').classList.remove('active');
  if (resolveDelayPrompt) resolveDelayPrompt(val);
};

// 🌟 強化版：處理上下鍵與滾輪步進循環跳轉 (0/min <-> 100)
window.handleProgressKeyLoop = (e, input, minVal) => {
  // 🌟 雙重防護：如果輸入框已被鎖定或唯讀，直接中斷，不作任何數字跳轉
  if (input.disabled || input.readOnly) return;

  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;

  // 徹底阻斷瀏覽器原生 number 的干擾
  e.preventDefault();
  e.stopPropagation();
  
  let val = parseInt(input.value, 10);
  if (isNaN(val)) val = minVal;

  if (e.key === 'ArrowDown') {
    // 🌟 在 0% 或 min 門檻時按下，循環跳到 100%
    input.value = (val <= minVal) ? 100 : val - 1;
  } else if (e.key === 'ArrowUp') {
    // 🌟 在 100% 時按上，循環跳回 0% 或 min 門檻
    input.value = (val >= 100) ? minVal : val + 1;
  }

  // 觸發一次 input 事件以更新可能連動的樣式
  input.dispatchEvent(new Event('input'));
};

// 🌟 手動輸入即時鎖死（oninput）：絕不允許超過 100，即時切除
window.handleProgressInputLimit = (input, minVal) => {
  if (input.value === '') return;

  let val = parseInt(input.value, 10);
  if (isNaN(val)) return;

  // 🌟 若手動輸入大於 100，直接砍成 100
  if (val > 100) {
    input.value = 100;
  }
};

// 🌟 失焦保護（onblur）：離開輸入框時若低於歷史門檻，強制校正回允許的最小值
window.handleProgressBlurLimit = (input, minVal) => {
  let val = parseInt(input.value, 10);
  if (isNaN(val) || val < minVal) {
    input.value = minVal;
  } else if (val > 100) {
    input.value = 100;
  }
};

window.confirmProgress = async (projId, taskIndex, plannedEnd) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj || !proj.tasks || !proj.tasks[taskIndex]) return;

  const tasks = [...proj.tasks];
  const targetTask = tasks[taskIndex];
  
  const isProjOwner = (proj.ownerId === auth.currentUser.uid);
  const taskAssigneeId = targetTask.assigneeId || proj.ownerId;
  const isMyTask = (auth.currentUser.uid === taskAssigneeId);
  const isAdmin = (currentUserData.role === 'admin');

  // 🌟 1. 採購「簽核送審」專屬卡關：只允許被指派的採購人員或管理員
  const isProcureApprovalTask = targetTask.isSubProjectTask && targetTask.name?.includes("簽核送審");
  if (isProcureApprovalTask) {
    if (!isMyTask && !isAdmin) {
      return alert("⚠️ 權限不足！");
    }
  } 
  // 🌟 2. 一般任務驗證：開案者、指派者或管理員
  else {
    if (!isProjOwner && !isMyTask && !isAdmin) {
      return alert("權限不足：您並非此任務細項之負責人或專案建立者，無法更新進度！");
    }
  }

  const inputElem = document.getElementById(`prog_input_${taskIndex}`);
  let newProg = parseInt(inputElem.value); 
  const oldProg = targetTask.progress || 0;
  if (isNaN(newProg) || newProg < 0) newProg = 0; 
  if (newProg > 100) newProg = 100;

  // 🌟 核心防倒退：一般人員禁止倒退，只有系統管理員 (admin) 可以下修進度
  if (currentUserData.role !== 'admin' && oldProg > 0 && newProg <= oldProg && !targetTask.isCompleted) { 
    alert(`錯誤：進度不能倒退或維持原進度！目前已達成 ${oldProg}%，下次更新需大於等於 ${oldProg + 1}%。(如需調降請聯繫系統管理員協助)`); 
    inputElem.value = Math.min(100, oldProg + 1); 
    return; 
  }

  const todayStr = getTodayStr();
  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  let passedDays = 0; 
  if (todayStr >= targetTask.start) passedDays = getWorkingDays(targetTask.start, todayStr);

  let delayReason = targetTask.delayReason || ""; 
  let currentRemark = "";
  
  if (newProg === 100) {
    if (todayStr > plannedEnd && !delayReason) {
      delayReason = await window.openCustomPrompt("⚠️ 任務已 Delay", "此任務已超出預計完成日，請填寫 Delay 原因 (必填)：", true);
      if (delayReason === null) { inputElem.value = oldProg; return; }
    } else {
      currentRemark = await window.openCustomPrompt("🎉 任務結案", "即將結案！可填寫結案備註 (選填)：", false);
      if (currentRemark === null) { inputElem.value = oldProg; return; }
    }
    
    targetTask.isCompleted = true; 
    targetTask.completedAt = ts; 
    targetTask.delayReason = delayReason;
    
    // 🌟 採購簽核送審 / 流程結案：自動推延同子專案後續任務，並啟動 30 天採購編輯期
    const isFlowTask = targetTask.isSubProjectTask && 
      (targetTask.name.includes("簽核送審") || targetTask.name.includes("協作流程") || targetTask.name.includes("簽核流程"));

    if (isFlowTask) {
        const parentSubName = targetTask.parentSubProject;
        const nextWorkingDay = getNextWorkingDayStr(todayStr); 
        const nowMs = Date.now();
        let modifiedCount = 0;
        
        tasks.forEach(t => {
            if (t.isSubProjectTask && t.parentSubProject === parentSubName && 
                !t.name.includes("簽核送審") && !t.name.includes("協作流程") && !t.name.includes("簽核流程")) {
                
                t.procureApprovedAt = nowMs; // 🌟 記錄通過時間，啟動專屬 30 天修改期起算點
                
                if (!t.isCompleted) {
                    const days = getWorkingDays(t.start, t.end) || 1;
                    t.start = nextWorkingDay;
                    t.end = calculateEndDateByDays(nextWorkingDay, days);
                    modifiedCount++;
                }
            }
        });
        alert(`🎉 簽核送審已完成結案！後續 ${modifiedCount} 個細項的起始日已自動設為下一個工作日 (${nextWorkingDay})，並已開放採購人員 15 天細項調整期。`);
    } else {
        alert("🎉 進度已達 100%！該任務已結案。");
    }
  } else { 
    currentRemark = await window.openCustomPrompt("📝 進度更新", "請輸入此次進度更新的備註事項 (選填)：", false);
    if (currentRemark === null) { inputElem.value = oldProg; return; }
    targetTask.isCompleted = false; 
    targetTask.completedAt = null; 
  }
  
  targetTask.progress = newProg; 
  targetTask.lastUpdatedAt = ts;

  if (!targetTask.history) targetTask.history = [];
  targetTask.history.push({ 
    timestamp: ts, 
    progress: newProg, 
    type: newProg === 100 ? 'complete' : 'update', 
    daysPassed: passedDays, 
    remark: currentRemark, 
    delayReason: delayReason || "" 
  });

  await updateDoc(doc(db, "projects", projId), { tasks });
  if (newProg !== 100) alert(`進度已更新為 ${newProg}%`);
};

document.getElementById("btn-add-project").addEventListener("click", async () => {
  const title = document.getElementById("proj-name").value.trim();
  const color = document.getElementById("proj-color").value;
  if (!title) return alert("請填寫主專案名稱！");

  // 開放瀏覽部門 (原協作部門)
  const collabCheckboxes = document.querySelectorAll('input[name="collab_dept"]:checked');
  const collaborators = Array.from(collabCheckboxes).map(cb => cb.value);

  const isNeedApproval = document.getElementById("chk-need-approval")?.checked || false;
  const isApplyCollab = document.getElementById("chk-apply-collab")?.checked || false;
  
  let approvalDesc = approvalQuill ? approvalQuill.root.innerHTML.trim() : "";
  if (approvalDesc === '<p><br></p>') approvalDesc = "";
  if (isNeedApproval && !approvalDesc) return alert("請填寫簽核說明！");

  const tasks = [];
  const todayStr = getTodayStr(); 
  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || auth.currentUser.email.split('@')[0];

  const allRows = document.querySelectorAll('#task-list-container > .form-row');

  for (let row of allRows) {
    if (row.classList.contains('task-row')) {
        const name = row.querySelector('.task-name').value.trim(); 
        const start = row.querySelector('.task-start').value; 
        const end = row.querySelector('.task-end').value;
        
        if (!name) continue; 
        if (!start || !end) return alert(`任務 [${name}] 不可有空白日期！`);
        if (start > end) return alert(`任務 [${name}] 的起始日不可大於完成日！`);
        
        let passedDays = 0; 
        if (todayStr >= start) passedDays = getWorkingDays(start, todayStr);
        
        tasks.push({ 
          name, start, end, progress: 0, isCompleted: false, completedAt: null, delayReason: "", lastUpdatedAt: ts, reportedCompleted: false, 
          assigneeId: auth.currentUser.uid,
          assigneeName: myName,
          createdAt: Date.now(), 
          isPendingAcceptance: false, 
          history: [{ timestamp: ts, progress: 0, type: 'create', daysPassed: passedDays, delayReason: '', remark: '專案建立' }] 
        });

    } else if (row.classList.contains('subproject-row')) {
        const subProjName = row.querySelector('.subproject-name').value.trim() || "未命名子專案";
        const assigneeSelect = row.querySelector('.subproject-assignee');
        const assigneeId = assigneeSelect.value;
        const assigneeName = assigneeId ? assigneeSelect.options[assigneeSelect.selectedIndex].text.split(' ')[0] : myName;
        const uidToAssign = assigneeId || auth.currentUser.uid;
        const isPending = (uidToAssign !== auth.currentUser.uid); 
        const subTasks = row.querySelectorAll('.sub-task-item');
        
        if (subTasks.length === 0) {
             tasks.push({ 
              name: `[${subProjName}] 尚未建立細項`, 
              start: todayStr, end: todayStr, progress: 0, isCompleted: false, completedAt: null, delayReason: "", lastUpdatedAt: ts, reportedCompleted: false, 
              assigneeId: uidToAssign,
              assigneeName: assigneeName,
              isSubProjectTask: true,
              parentSubProject: subProjName, 
              createdAt: Date.now(), 
              isPendingAcceptance: isPending, 
              assignedByUid: auth.currentUser.uid,
              assignedByName: myName,
              assignedAt: ts,
              history: [{ timestamp: ts, progress: 0, type: 'create', daysPassed: 0, delayReason: '', remark: '建立空子專案' }] 
            });
        } else {
            for (let subRow of subTasks) {
                const sName = subRow.querySelector('.sub-task-name').value.trim();
                const sStart = subRow.querySelector('.sub-task-start').value;
                const sEnd = subRow.querySelector('.sub-task-end').value;
                
                if (!sName) continue;
                if (!sStart || !sEnd) return alert(`子專案 [${subProjName}] 內的細項不可有空白日期！(請確認是否已填寫天數)`);
                if (sStart > sEnd) return alert(`子專案任務 [${sName}] 的起始日不可大於完成日！`);
                
                let passedDays = 0; 
                if (todayStr >= sStart) passedDays = getWorkingDays(sStart, todayStr);

                tasks.push({ 
                  name: `[${subProjName}] ${sName}`, 
                  start: sStart, end: sEnd, progress: 0, isCompleted: false, completedAt: null, delayReason: "", lastUpdatedAt: ts, reportedCompleted: false, 
                  assigneeId: uidToAssign,
                  assigneeName: assigneeName,
                  isSubProjectTask: true,
                  parentSubProject: subProjName, 
                  createdAt: Date.now(), 
                  isPendingAcceptance: isPending, 
                  assignedByUid: auth.currentUser.uid,
                  assignedByName: myName,
                  assignedAt: ts,
                  history: [{ timestamp: ts, progress: 0, type: 'create', daysPassed: passedDays, delayReason: '', remark: '子專案指派建立' }] 
                });
            }
        }
    }
  }
  
  if (tasks.length === 0) return alert("請至少新增一項任務或子專案！(名稱不可空白)");

  const targetUser = allUsersList.find(u => u.uid === viewingUserId) || { name: currentUserData.name, uid: auth.currentUser.uid };
  const ownerNameToSave = targetUser.name || currentUserData.name;
  const myDept = currentUserData.dept || "設計部";

  // 🌟 1. 自動檢查：專案內是否有任何子專案指派給「不同部門」的人員
  let hasCrossDeptSubProject = false;
  let crossDeptTargetInfo = [];

  tasks.forEach(t => {
      if (t.isSubProjectTask && t.assigneeId && t.assigneeId !== auth.currentUser.uid) {
          const u = allUsersList.find(x => x.uid === t.assigneeId);
          const uDept = u ? (u.dept || "設計部") : myDept;
          if (uDept !== myDept) {
              hasCrossDeptSubProject = true;
              const infoStr = `${uDept}-${t.assigneeName}`;
              if (!crossDeptTargetInfo.includes(infoStr)) {
                  crossDeptTargetInfo.push(infoStr);
              }
          }
      }
  });

  // 🌟 2. 判斷最終流程：只要含跨部門子專案，強制判定為需要簽核與申請協作
  const finalIsNeedApproval = isNeedApproval || hasCrossDeptSubProject;
  const finalIsApplyCollab = isApplyCollab || hasCrossDeptSubProject;

  let projectStatus = 'active';
  const approvalHistory = [];

  if (finalIsNeedApproval) {
    projectStatus = 'pending_approval'; // 轉入審核中

    if (finalIsApplyCollab) {
      // 若是因為跨部門子專案自動升級，給予明確說明
      let finalDesc = approvalDesc;
      if (hasCrossDeptSubProject && !finalDesc) {
        finalDesc = `專案內包含跨部門協作子專案 (指派至：${crossDeptTargetInfo.join('、')})，申請轉由最高主管指派負責人。`;
      }

      approvalHistory.push({
        step: hasCrossDeptSubProject ? '提出申請協作 (含跨部門子專案)' : '提出申請協作',
        operatorName: myName,
        operatorUid: auth.currentUser.uid,
        role: roleNames[currentUserData.role] || currentUserData.role,
        time: ts,
        remark: finalDesc || '申請協作流程',
        targetRole: '第一道關卡：待最高級主管審核指派'
      });
    } else {
      approvalHistory.push({
        step: '送出專案簽核',
        operatorName: myName,
        operatorUid: auth.currentUser.uid,
        role: roleNames[currentUserData.role] || currentUserData.role,
        time: ts,
        remark: approvalDesc || '專案開案簽核',
        targetRole: '第一道關卡：待最高級主管同意'
      });
    }
  }

  // 🌟 3. 寫入 Firebase (注意欄位變更為 finalIsNeedApproval 與 finalIsApplyCollab)
  const docRef = await addDoc(collection(db, "projects"), { 
    title, 
    color, 
    collaborators, 
    ownerId: viewingUserId, 
    ownerName: ownerNameToSave, 
    tasks: tasks, 
    status: projectStatus,
    createdAt: serverTimestamp(),
    approvalConfig: {
      isNeedApproval: finalIsNeedApproval,
      isApplyCollab: finalIsApplyCollab,
      approvalDesc: approvalDesc || (hasCrossDeptSubProject ? `跨部門子專案協作：${crossDeptTargetInfo.join('、')}` : ''),
      currentStage: finalIsNeedApproval ? 'top_manager' : 'done', // 進入第一關：最高主管
      currentAssigneeUid: "",                                     // 清空待指派
      approvalStatus: finalIsNeedApproval ? (finalIsApplyCollab ? 'pending_collab_dispatch' : 'pending_top_approval') : 'none'
    },
    approvalHistory: approvalHistory
  });

  // 🌟 [補上] 若專案需審核或跨部門協作，即時寄信通知所有最高主管
  if (finalIsNeedApproval) {
    sendNotificationEmail({
      targetRole: 'top_manager',
      projTitle: title,
      type: finalIsApplyCollab ? '跨部門協作審核通知' : '專案開案簽核通知',
      reason: approvalDesc || (hasCrossDeptSubProject ? `跨部門子專案協作：${crossDeptTargetInfo.join('、')}` : '專案申請開案審核'),
      senderName: myName
    });
  }

  // 🌟 4. 提示訊息分流
  if (hasCrossDeptSubProject) {
    alert(`🎉 專案內包含跨部門子專案（指派至：${crossDeptTargetInfo.join('、')}）！\n系統已自動升級為【協作流程】，送交最高級主管進行第一道關卡審核指派。`);
  } else if (isNeedApproval) {
    alert("🎉 專案已成功送出簽核！已送交最高級主管審核。");
  } else {
    alert("🎉 新專案已成功建立！開放 7 日自由編輯期。");
  }

  const chkApproval = document.getElementById("chk-need-approval");
  if (chkApproval) {
    chkApproval.checked = false;
    window.toggleApprovalOptions(false);
  }
  document.getElementById("proj-name").value = ""; 
  document.getElementById("task-list-container").innerHTML = ""; 
  addTaskRow(); 
  document.getElementById('create-project-section').style.display = 'none';
  
  // 🌟 就是換這裡：只刪除剛才成功送出的那份草稿，其他正在編輯的草稿繼續保留！
  let currentDrafts = getAllDrafts();
  currentDrafts = currentDrafts.filter(d => d.title !== title);
  localStorage.setItem(getDraftStorageKey(), JSON.stringify(currentDrafts));
  window.checkDraftStatus();

  if (isNeedApproval) {
    setProjectFilter('pending_approval');
  } else {
    setProjectFilter('ongoing');
  }
  selectedProjectId = docRef.id;
  renderProjects(); 
});

window.deleteCurrentProject = async () => { 
  const projIdToDelete = selectedProjectId;
  if (!projIdToDelete || projIdToDelete === 'SUMMARY') {
    return alert("請先選取要刪除的專案！");
  }

  const p = allProjectsData.find(x => x.id === projIdToDelete);
  if (!p) return alert("找不到欲刪除的專案！");

  const isOwner = (auth.currentUser?.uid === p.ownerId);
  const inGrace = isOwner && isWithin7DaysGracePeriod(p);
  const isAdminOrEditor = (currentUserData.role === 'admin' || currentUserData.canEdit);

  if (!isAdminOrEditor && !inGrace) {
    return alert("⚠️ 權限不足！專案主檔已超過 7 天寬限期，無法刪除，請聯繫管理員協助。");
  }
  
  if (!confirm(`⚠️ 確定要將專案【${p.title}】移入回收筒嗎？\n專案將移至「🗑️ 回收筒」，您隨時可以前往復原！`)) {
    return;
  }

  try {
    const ts = new Date().toLocaleString('zh-TW', { hour12: false });

    // 🌟 核心：改為軟刪除，只打上標籤，所有細項與進度毫髮無損
    await updateDoc(doc(db, "projects", projIdToDelete), {
      isDeleted: true,
      deletedAt: ts,
      deletedByUid: auth.currentUser?.uid,
      deletedByName: currentUserData.name || "使用者"
    });

    selectedProjectId = 'SUMMARY'; 
    alert(`🗑️ 專案【${p.title}】已移入回收筒！`); 
    renderProjects();
    if (window.renderNotifications) window.renderNotifications();

  } catch (err) {
    console.error("移入回收筒失敗：", err);
    alert("移入回收筒失敗：" + err.message);
  }
};

function loadAdHocEvents() { 
  onSnapshot(query(collection(db, "ad_hoc_events")), (snapshot) => { 
    allAdHocData = []; 
    snapshot.forEach(docSnap => allAdHocData.push({ id: docSnap.id, ...docSnap.data() })); 
    renderAdHocEvents(); 

    // 🌟 改用防抖排程器，避免事件紀錄載入時又重複重繪專案列表
    if (typeof window.triggerProjectsUpdate === 'function') {
      window.triggerProjectsUpdate();
    } else {
      renderProjects();
    }
  }); 
}

function renderAdHocEvents() {
  const tbody = document.getElementById("adhoc-list-tbody"); 
  tbody.innerHTML = "";
  const filtered = allAdHocData.filter(e => e.ownerId === viewingUserId);
  
  filtered.sort((a, b) => {
    let tA = a.createdAt?.toMillis ? a.createdAt.toMillis() : Date.now();
    let tB = b.createdAt?.toMillis ? b.createdAt.toMillis() : Date.now();
    return tB - tA;
  });

  const isGlobalEditor = (currentUserData.role === 'admin' || currentUserData.canEdit === true);

  filtered.forEach(evt => {
    let isOwner = (evt.ownerId === auth.currentUser.uid);
    let createdTime = evt.createdAt && typeof evt.createdAt.toMillis === 'function' ? evt.createdAt.toMillis() : Date.now();
    let inGracePeriod = ((Date.now() - createdTime) / (1000 * 60 * 60 * 24)) <= 7;
    let canEditEvent = isGlobalEditor || (isOwner && inGracePeriod);
    
    let editHtml = canEditEvent ? `<button class="action-btn" style="margin-left:4px; border-color:var(--warning); color:var(--warning);" onclick="openGeneralEdit('adhoc', '${evt.id}')">✏️</button>` : '';
    let actionHtml = !evt.isCompleted && isOwner ? `<button class="action-btn" onclick="completeAdHoc('${evt.id}')">完成</button>` : '';
    let delHtml = (currentUserData.role === 'admin' || currentUserData.role === 'top_manager' || canEditEvent) ? `<button class="action-btn danger" style="margin-left:4px;" onclick="deleteAdHoc('${evt.id}')">刪除</button>` : '';

    // 🌟 計算工時天數與判斷是否 Delay (每天 8 小時)
    const eDate = evt.startDate || getTodayStr();
    const hours = evt.estHours || 1;
    const daysNeeded = Math.max(1, Math.ceil(hours / 8));
    const estEndDate = calculateEndDateByDays(eDate, daysNeeded);
    const isDelay = !evt.isCompleted && (getTodayStr() > estEndDate);

    let statusPill = '<span class="pill pill-warning">處理中</span>';
    if (evt.isCompleted) {
      statusPill = '<span class="pill pill-success">已完成</span>';
    } else if (isDelay) {
      statusPill = '<span class="pill pill-danger">Delay</span>';
    }

    // 🌟 解析並格式化「實際完成時間」：拆成兩行 (24小時制，不含上下午)
    let completedTimeHtml = "-";
    if (evt.isCompleted && evt.completedAt) {
      try {
        let cleanTs = evt.completedAt.replace(/(上午|下午|AM|PM|\s)+/g, ' ').trim();
        let parts = cleanTs.split(' ');
        let datePart = parts[0] || "";
        let timePart = parts[1] || "";
        if (datePart && timePart) {
          completedTimeHtml = `<div style="font-weight: 600; line-height: 1.25;">${datePart}</div><div style="color: #64748b; font-size: 11px; margin-top: 2px;">${timePart}</div>`;
        } else {
          completedTimeHtml = `<div style="font-weight: 600;">${evt.completedAt}</div>`;
        }
      } catch (e) {
        completedTimeHtml = evt.completedAt;
      }
    }

    const tr = document.createElement("tr"); 
    tr.innerHTML = `
      <td style="width: 160px; max-width: 180px; word-break: break-all; line-height: 1.4;">
        <strong>${evt.title}</strong>
      </td>
      <td style="word-break: break-all; width: auto;">
          <div class="ql-snow" style="border: none;">
              <div class="ql-editor" style="padding: 0; min-height: auto; font-size: inherit;">
                  ${evt.reason}
              </div>
          </div>
      </td>
      <td style="white-space: nowrap; width: 1%; text-align: center;">${evt.startDate || '-'}</td>
      <td style="white-space: nowrap; width: 95px; text-align: center; vertical-align: middle;">
          ${completedTimeHtml}
      </td>
      <td style="white-space: nowrap; width: 1%; text-align: center;">${statusPill}</td>
      <td style="white-space: nowrap; width: 1%; text-align: center;">${actionHtml}${editHtml}${delHtml}</td>
    `; 
    tbody.appendChild(tr);
  });
}

document.getElementById("btn-add-adhoc").addEventListener("click", async () => {
  const title = document.getElementById("adhoc-title").value.trim(); 

  // 從 Quill 抓取 HTML 內容
  let reason = adhocQuill ? adhocQuill.root.innerHTML.trim() : "";
  if (reason === '<p><br></p>') reason = "";

  const start = document.getElementById("adhoc-start").value;
  const estHours = parseInt(document.getElementById("adhoc-est-hours")?.value) || 1;

  if (!title || !reason || !start) return alert("請填寫完整名稱、事件開始日期與原因！");
  
  const targetUser = allUsersList.find(u => u.uid === viewingUserId) || { name: currentUserData.name };
  await addDoc(collection(db, "ad_hoc_events"), { 
    ownerId: viewingUserId, 
    ownerName: targetUser.name || '', 
    title, 
    reason,
    estHours: estHours,
    startDate: start, 
    startDateTime: new Date().toLocaleString('zh-TW', { hour12: false }), 
    isCompleted: false, 
    createdAt: serverTimestamp() 
  });
  document.getElementById("adhoc-title").value = ""; 
  document.getElementById("adhoc-start").value = ""; 
  if (document.getElementById("adhoc-est-hours")) document.getElementById("adhoc-est-hours").value = "1";

  // 送出時若存在同名草稿，自動清除
  if (typeof getAllAdHocDrafts === 'function') {
    let adhocDrafts = getAllAdHocDrafts();
    adhocDrafts = adhocDrafts.filter(d => d.title !== title);
    localStorage.setItem(getAdHocDraftStorageKey(), JSON.stringify(adhocDrafts));
    if (window.checkAdHocDraftStatus) window.checkAdHocDraftStatus();
  }

  // 🌟 送出後清空 Quill 編輯器
  if (adhocQuill) adhocQuill.root.innerHTML = "";

  // 🌟 新增這行：事件新增完成後，立刻刷新週報的選單資料快取
  if (window.refreshAllWeeklyTaskSelects) {
    window.refreshAllWeeklyTaskSelects();
  }

  alert("事件紀錄完成！");
});

window.completeAdHoc = async (id) => { 
  // 🌟 使用 24 小時制，不帶上下午字樣
  const nowTs = new Date().toLocaleString('zh-TW', { hour12: false });
  await updateDoc(doc(db, "ad_hoc_events", id), { isCompleted: true, completedAt: nowTs }); 
};

window.deleteAdHoc = async (id) => { 
  const evt = allAdHocData.find(e => e.id === id);
  if (!evt) return;

  let createdTime = evt.createdAt && typeof evt.createdAt.toMillis === 'function' ? evt.createdAt.toMillis() : Date.now();
  let inGracePeriod = ((Date.now() - createdTime) / (1000 * 60 * 60 * 24)) <= 7;
  let isOwner = (evt.ownerId === auth.currentUser.uid);
  let isGlobalEditor = (currentUserData.role === 'admin' || currentUserData.role === 'top_manager' || currentUserData.canEdit);

  if (!isGlobalEditor && !(isOwner && inGracePeriod)) {
    return alert("權限不足！事件已超過 7 天寬限期，無法刪除！");
  }

  if(confirm("確定刪除此紀錄？")) await deleteDoc(doc(db, "ad_hoc_events", id)); 
};

window.initWeeklyDateAndLeave = () => {
  const dateInput = document.getElementById("rep-date");
  const container = document.getElementById("leave-options-container");
  if (!dateInput || !container) return;

  const today = new Date();
  const days = ['日', '一', '二', '三', '四', '五', '六'];
  const day = today.getDay(); 
  
  dateInput.value = `${today.getFullYear()}/${today.getMonth() + 1}/${today.getDate()} (${days[day]})`; 

  const dStr = String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  
  const tmr = new Date(today);
  tmr.setDate(today.getDate() + 1);
  const tmrDay = tmr.getDay();
  const tmrStr = String(tmr.getMonth() + 1).padStart(2, '0') + '-' + String(tmr.getDate()).padStart(2, '0');

  const isTodayHoliday = !!taiwanHolidayMap[dStr];
  const isTmrHoliday = !!taiwanHolidayMap[tmrStr];
  const isTmrWeekend = (tmrDay === 0 || tmrDay === 6);

  if (day >= 1 && day <= 4 && !isTodayHoliday && !isTmrHoliday && !isTmrWeekend) {
    container.style.display = "flex";
  } else {
    container.style.display = "none";
    document.querySelectorAll('input[name="leave_type"]').forEach(r => r.checked = false);
    document.getElementById('leave-other-reason').style.display = 'none';
    document.getElementById('leave-other-reason').value = '';
  }
};

document.querySelectorAll('input[name="leave_type"]').forEach(radio => {
  radio.addEventListener("change", (e) => {
    const reasonInput = document.getElementById("leave-other-reason");
    if(e.target.value === "other") {
      reasonInput.style.display = "block";
    } else {
      reasonInput.style.display = "none";
      reasonInput.value = "";
    }
  });
});

// 🌟 2. 產生主專案選單：嚴格透過 getAvailableTasks 篩選 (只顯示有 1% 以上且未鎖定細項的主專案)
window.populateWeeklyProjSelect = (selectElem) => {
  if (!selectElem) return;
  const currentVal = selectElem.value;
  selectElem.innerHTML = '<option value="">-- 請選擇主專案/事件/其他 --</option>';
  
  // 只撈出「未刪除」且「內部有可回報細項 (1%以上、未鎖定)」的主專案
  const availableProjs = allProjectsData.filter(p => !p.isDeleted && window.getAvailableTasks(p.id).length > 0);
  
  availableProjs.forEach(p => { 
    const prefix = p.ownerId !== viewingUserId ? '👥 ' : '';
    selectElem.innerHTML += `<option value="${p.id}">${prefix}${p.title || '未命名專案'}</option>`; 
  });
  
  selectElem.innerHTML += `<option value="SPECIAL_ADHOC">📝 事件紀錄</option>`;
  selectElem.innerHTML += `<option value="SPECIAL_OTHER">📌 其他</option>`;

  // 嘗試保留原本選中的值
  if (currentVal && Array.from(selectElem.options).some(opt => opt.value === currentVal)) {
    selectElem.value = currentVal;
  }
};

window.onWeeklyTaskSelectChange = (selectElem) => {
  const row = selectElem.closest('.weekly-item-row');
  if (!row) return;
  const projSelect = row.querySelector('.weekly-proj-select');
  
  if (projSelect.value === 'SPECIAL_ADHOC') {
     const eventId = selectElem.value;
     if (eventId) {
        const evt = allAdHocData.find(e => e.id === eventId);
        if (evt) {
          if (row._quill) row._quill.root.innerHTML = evt.reason || '';
        }
     } else {
        if (row._quill) row._quill.root.innerHTML = '';
     }
  }
};

// 🌟 細項選單：透過 getAvailableTasks 嚴格載入可選細項
window.updateWeeklyTaskSelect = (selectElem) => {
  const row = selectElem.closest('.weekly-item-row');
  if (!row) return;
  const taskSelect = row.querySelector('.weekly-task-select');
  if (!taskSelect) return;
  const projId = selectElem.value;
  
  if (projId === 'SPECIAL_OTHER') {
     taskSelect.style.display = 'none'; 
     taskSelect.innerHTML = '<option value="">-- 無需細項 --</option>';
     taskSelect.value = '';
     return;
  }
  
  taskSelect.style.display = 'block'; 
  
  if (projId === 'SPECIAL_ADHOC') {
     taskSelect.innerHTML = '<option value="">-- 請選擇事件紀錄 --</option>';
     const availableAdHocs = window.getAvailableAdHocEvents();
     availableAdHocs.forEach(evt => {
        taskSelect.innerHTML += `<option value="${evt.id}">${evt.title}</option>`;
     });
     return;
  }
  
  taskSelect.innerHTML = '<option value="">-- 請選擇細項 --</option>';
  if (!projId) return;
  
  const availableTasks = window.getAvailableTasks(projId);
  availableTasks.forEach(t => { 
    taskSelect.innerHTML += `<option value="${t.index}">${t.name} (${t.progress}%)</option>`; 
  });
};

window.addWeeklyRow = () => {
  const container = document.getElementById("weekly-items-container");
  const rowId = 'weekly_editor_' + Date.now() + '_' + Math.floor(Math.random() * 1000);

  const div = document.createElement('div'); 
  div.className = "weekly-item-row"; 
  div.style.cssText = "display:flex; gap:16px; margin-bottom:12px; align-items:flex-start; border: 1px solid var(--border-light); padding: 12px; border-radius: 8px; background: #fafafa;";
  
  div.innerHTML = `
    <div style="flex:1; display:flex; flex-direction:column; gap:8px; border-right: 1px dashed var(--border); padding-right:16px;">
      <select class="input-control weekly-proj-select" onchange="updateWeeklyTaskSelect(this)" style="background:#fff;"></select>
      <select class="input-control weekly-task-select" onchange="onWeeklyTaskSelectChange(this)" style="background:#fff;">
        <option value="">-- 請先選擇主專案 --</option>
      </select>
    </div>
    <div style="flex:2.5; min-width:0;" class="weekly-quill-wrapper">
      <div id="${rowId}"></div>
    </div>
    <button type="button" class="action-btn danger" onclick="this.parentElement.remove()" style="padding: 6px 10px; margin-left: 4px; align-self: center;">X</button>
  `;
  container.appendChild(div); 
  populateWeeklyProjSelect(div.querySelector('.weekly-proj-select'));

  // 🌟 初始化週報欄位的微型 Quill 實例
  div._quill = new Quill(`#${rowId}`, {
    modules: { toolbar: weeklyToolbarOptions },
    theme: 'snow',
    placeholder: '請填寫此任務的進度說明...'
  });
};

// 🌟 新增：即時動態刷新所有細項選單（包含最新事件紀錄）
window.refreshAllWeeklyTaskSelects = function() {
  const rows = document.querySelectorAll('.weekly-item-row');
  rows.forEach(r => {
    const pSel = r.querySelector('.weekly-proj-select');
    const tSel = r.querySelector('.weekly-task-select');
    if (pSel && tSel && pSel.value === 'SPECIAL_ADHOC') {
      const currentSelectedTaskId = tSel.value; // 記住同仁剛選的
      tSel.innerHTML = '<option value="">-- 請選擇事件紀錄 --</option>';
      const availableAdHocs = window.getAvailableAdHocEvents();
      availableAdHocs.forEach(evt => {
        tSel.innerHTML += `<option value="${evt.id}">${evt.title}</option>`;
      });
      if (currentSelectedTaskId) {
        tSel.value = currentSelectedTaskId;
      }
    }
  });
};

// 🌟 主專案與細項選單同步即時刷新（免重整網頁）
window.refreshAllWeeklyProjSelects = function() {
  const rows = document.querySelectorAll('.weekly-item-row');
  rows.forEach(r => {
    const pSel = r.querySelector('.weekly-proj-select');
    const tSel = r.querySelector('.weekly-task-select');
    if (!pSel) return;

    const prevProjVal = pSel.value;
    const prevTaskVal = tSel ? tSel.value : "";

    // 1. 重新載入主專案清單
    window.populateWeeklyProjSelect(pSel);

    // 2. 若原本有選中主專案，還原選中狀態，並立刻重新載入該專案的「細項選單」！
    if (prevProjVal && Array.from(pSel.options).some(opt => opt.value === prevProjVal)) {
      pSel.value = prevProjVal;
      window.updateWeeklyTaskSelect(pSel);
      
      // 3. 若原本有選中細項，一併保留選中狀態
      if (tSel && prevTaskVal && Array.from(tSel.options).some(opt => String(opt.value) === String(prevTaskVal))) {
        tSel.value = prevTaskVal;
      }
    }
  });
};

function loadWeeklyReports() { 
  onSnapshot(query(collection(db, "weekly_reports")), (snapshot) => { 
    allWeeklyData = []; 
    snapshot.forEach(docSnap => allWeeklyData.push({ id: docSnap.id, ...docSnap.data() })); 
    renderWeeklyReports(); 
    refreshAllWeeklyProjSelects();
  }); 
}

function isWeeklyReportEditable(w) {
  if (w.supervisorNoted || w.topManagerNoted) return false;
  if (!w.createdAt) return true;
  const createdTime = w.createdAt.toMillis ? w.createdAt.toMillis() : Date.now();
  const diffDays = (Date.now() - createdTime) / (1000 * 60 * 60 * 24);
  return diffDays <= 2;
}

function renderWeeklyReports() {
  const tbody = document.getElementById("weekly-list-tbody"); 
  tbody.innerHTML = "";
  const filtered = allWeeklyData.filter(e => e.ownerId === viewingUserId);
  filtered.sort((a,b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0)); 
  
  const days = ['日', '一', '二', '三', '四', '五', '六'];

  filtered.forEach((w, index) => {
    let isOwner = (w.ownerId === auth.currentUser.uid);
    
    // 任一主管已閱或已逾 2 天，本人不可自行修改或刪除
    const hasAnyNoted = (w.supervisorNoted === true || w.topManagerNoted === true);
    let isAllowedTime = isWeeklyReportEditable(w);
    const canModify = isOwner && !hasAnyNoted && isAllowedTime;

    // 🌟 主管或管理員具備協助刪除已閱週報的權限
    const isBossOrAdmin = (
      currentUserData.role === 'admin' || 
      currentUserData.role === 'top_manager' || 
      w.ownerSupervisorId === auth.currentUser.uid
    );

    let editHtml = canModify ? `<button class="action-btn" style="margin-right:6px; border-color:var(--warning); color:var(--warning);" onclick="openGeneralEdit('weekly', '${w.id}')">✏️ 編輯</button>` : '';
    let delHtml = (canModify || isBossOrAdmin) ? `<button class="action-btn danger" onclick="deleteWeekly('${w.id}')">刪除</button>` : '';
    
    let supText = w.supervisorNoted ? '<span style="color:var(--success); font-weight:bold;">Noted</span>' : '<span style="color:var(--text-muted);">待閱</span>';
    let topText = w.topManagerNoted ? '<span style="color:var(--success); font-weight:bold;">Noted</span>' : '<span style="color:var(--text-muted);">待閱</span>';
    
    let fillTimeStr = '-';
    if (w.createdAt) {
      const d = w.createdAt.toDate();
      const yyyy = d.getFullYear(); 
      const mm = d.getMonth() + 1; 
      const dd = d.getDate();
      let hours = d.getHours(); 
      let ampm = hours >= 12 ? '下午' : '上午';
      hours = hours % 12; 
      hours = hours ? hours : 12; 
      let minutes = String(d.getMinutes()).padStart(2, '0'); 
      let seconds = String(d.getSeconds()).padStart(2, '0');
      fillTimeStr = `${yyyy}/${mm}/${dd} ${ampm}${hours}:${minutes}:${seconds} (${days[d.getDay()]})`;
    }
    
    const tr = document.createElement("tr"); 
    tr.innerHTML = `<td>${index + 1}</td><td><strong>${w.ownerName}</strong></td><td>${fillTimeStr}</td><td>${supText}</td><td>${topText}</td><td><button class="action-btn" style="margin-right:6px;" onclick="openWeeklyModal('${w.id}')">瀏覽報告</button>${editHtml}${delHtml}</td>`; 
    tbody.appendChild(tr);
  });
}

document.getElementById("btn-add-weekly").addEventListener("click", async () => {
  try {
    const today = new Date();
    const days = ['日', '一', '二', '三', '四', '五', '六'];
    let dateStr = document.getElementById("rep-date").value || `${today.getFullYear()}/${today.getMonth() + 1}/${today.getDate()} (${days[today.getDay()]})`; 

    let leaveType = "";
    let leaveReason = "";
    const leaveContainer = document.getElementById("leave-options-container");
    
    if (leaveContainer.style.display === "flex") {
      const checked = document.querySelector('input[name="leave_type"]:checked');
      if (!checked) return alert("【注意】星期一至四提交週報，請務必勾選右側的請假或其他原因！");
      leaveType = checked.value;
      if (leaveType === "other") {
        leaveReason = document.getElementById("leave-other-reason").value.trim();
        if (!leaveReason) return alert("請填寫「其他」選項的理由說明！");
      }
    }

    const rows = document.querySelectorAll('.weekly-item-row'); 
    const items = [];
    let hasIncomplete = false;

    rows.forEach(r => {
      const pSel = r.querySelector('.weekly-proj-select'); 
      const tSel = r.querySelector('.weekly-task-select'); 
      
      let content = "";
      if (r._quill) {
        content = r._quill.root.innerHTML.trim();
        if (content === '<p><br></p>') content = "";
      } else {
        content = r.querySelector('.weekly-content')?.value.trim() || "";
      }
      
      if (pSel.value || content) {
        if (pSel.value === 'SPECIAL_OTHER') {
          if (content) {
            items.push({ projectId: pSel.value, projectName: "📌 其他", taskId: "", taskName: "", content: content });
          } else {
            hasIncomplete = true;
          }
        } else if (pSel.value === 'SPECIAL_ADHOC') {
          if (tSel.value && content) {
            items.push({ projectId: pSel.value, projectName: "📝 事件紀錄", taskId: tSel.value, taskName: tSel.options[tSel.selectedIndex].text, content: content });
          } else {
            hasIncomplete = true;
          }
        } else if (pSel.value && tSel.value !== "" && content) {
          const targetProj = allProjectsData.find(p => p.id === pSel.value);
          const targetTask = targetProj?.tasks?.[parseInt(tSel.value)];
          const curProg = targetTask ? (parseInt(targetTask.progress) || 0) : 0;
          items.push({ 
            projectId: pSel.value, 
            projectName: pSel.options[pSel.selectedIndex].text, 
            taskId: tSel.value, 
            taskName: tSel.options[tSel.selectedIndex].text, 
            progress: curProg,
            content: content 
          });
        } else {
          hasIncomplete = true;
        }
      }
    });

    if (hasIncomplete) return alert("您有填寫到一半的進度項目，請確認填寫完整 (包含專案、細項與說明)，或將該列的文字清空/刪除！");
    
    if (items.length === 0 && !leaveType) {
      return alert("請完整填寫至少一項任務進度說明！");
    }

    const targetUser = allUsersList.find(u => u.uid === viewingUserId) || { name: currentUserData.name, supervisorId: null };
    const supervisorId = targetUser.supervisorId || null; 
    const currentOwnerId = viewingUserId || auth.currentUser.uid;

    // 1. 新增週報至資料庫
    await addDoc(collection(db, "weekly_reports"), { 
      ownerId: currentOwnerId, 
      ownerName: targetUser.name || '', 
      ownerSupervisorId: supervisorId, 
      reportDate: dateStr, 
      items: items, 
      leaveType: leaveType || "", 
      leaveReason: leaveReason || "",
      createdAt: serverTimestamp(), 
      supervisorNoted: false, 
      topManagerNoted: false 
    });

    // 🌟 2. 送出週報瞬間：立即將此次回報中「已達 100% 完成」的專案細項與「已完成」的事件紀錄鎖定 (reportedCompleted = true)
    const projectUpdates = {};
    const adhocUpdates = [];

    items.forEach(item => {
      if (item.projectId === 'SPECIAL_OTHER') return;

      if (item.projectId === 'SPECIAL_ADHOC') {
        const evt = allAdHocData.find(a => a.id === item.taskId);
        if (evt && evt.isCompleted && !evt.reportedCompleted) {
          adhocUpdates.push(item.taskId);
        }
        return;
      }

      const p = allProjectsData.find(x => x.id === item.projectId);
      if (p && p.tasks) {
        const tIndex = parseInt(item.taskId);
        const taskObj = p.tasks[tIndex];
        if (taskObj && (taskObj.isCompleted || parseInt(taskObj.progress) >= 100) && !taskObj.reportedCompleted) {
          if (!projectUpdates[p.id]) projectUpdates[p.id] = [...p.tasks];
          projectUpdates[p.id][tIndex] = { ...projectUpdates[p.id][tIndex], reportedCompleted: true };
        }
      }
    });

    for (let pId in projectUpdates) {
      await updateDoc(doc(db, "projects", pId), { tasks: projectUpdates[pId] });
    }
    for (let aId of adhocUpdates) {
      await updateDoc(doc(db, "ad_hoc_events", aId), { reportedCompleted: true });
    }
    
    initWeeklyDateAndLeave(); 
    document.getElementById("weekly-items-container").innerHTML = ""; 
    addWeeklyRow(); 
    alert("🎉 週報已成功送出！已完成的細項與事件已自動鎖定。");
    
  } catch (err) {
    console.error("送出週報錯誤：", err);
    alert("發生系統錯誤導致無法送出：" + err.message);
  }
});

window.deleteWeekly = async (id) => { 
  const report = allWeeklyData.find(w => w.id === id);
  if (!report) return;

  const isOwner = (report.ownerId === auth.currentUser.uid);
  const isAllowed = isWeeklyReportEditable(report);
  const isBossOrAdmin = (
    currentUserData.role === 'admin' || 
    currentUserData.role === 'top_manager' || 
    report.ownerSupervisorId === auth.currentUser.uid
  );

  if (!isOwner && !isBossOrAdmin) return alert("權限不足！");
  if (isOwner && !isAllowed && !isBossOrAdmin) {
    return alert("此週報已逾 2 天或已經主管審閱鎖定，無法自行刪除！請聯繫主管協助刪除。");
  }

  if (!confirm(`確定要刪除【${report.ownerName}】的此份週報嗎？\n（刪除後，該週報內鎖定的細項與事件將立即恢復為可選擇狀態）`)) return;

  try {
    const projectUpdates = {};
    const adhocUpdates = [];

    // 1. 先從本地 allWeeklyData 陣列移除這筆週報，確保後續判斷 100% 即時生效
    allWeeklyData = allWeeklyData.filter(w => w.id !== id);
    const remainingReports = allWeeklyData.filter(w => w.ownerId === report.ownerId);

    (report.items || []).forEach(item => {
      const pId = item.projectId || item.projId;
      if (!pId || pId === 'SPECIAL_OTHER') return;

      // (A) 恢復「事件紀錄」可選狀態
      if (pId === 'SPECIAL_ADHOC') {
        const evt = allAdHocData.find(a => a.id === item.taskId);
        if (evt) {
          const stillInOtherReport = remainingReports.some(w => 
            (w.items || []).some(i => (i.projectId === 'SPECIAL_ADHOC' || i.projId === 'SPECIAL_ADHOC') && String(i.taskId) === String(item.taskId))
          );
          if (!stillInOtherReport) {
            evt.reportedCompleted = false; // 🌟 立即解除本地記憶體鎖定
            adhocUpdates.push(item.taskId);
          }
        }
        return;
      }

      // (B) 恢復「主專案細項」可選狀態
      const p = allProjectsData.find(x => x.id === pId);
      if (p && p.tasks) {
        const tIndex = parseInt(item.taskId);
        if (!isNaN(tIndex) && p.tasks[tIndex]) {
          const stillInOtherReport = remainingReports.some(w => 
            (w.items || []).some(i => (i.projectId === pId || i.projId === pId) && String(i.taskId) === String(tIndex))
          );
          if (!stillInOtherReport) {
            p.tasks[tIndex].reportedCompleted = false; // 🌟 立即解除本地記憶體鎖定
            if (!projectUpdates[p.id]) projectUpdates[p.id] = [...p.tasks];
            projectUpdates[p.id][tIndex] = { ...projectUpdates[p.id][tIndex], reportedCompleted: false };
          }
        }
      }
    });

    // 🌟 2. 不必等雲端回應，立刻在畫面上刷新主專案與細項選單！
    if (typeof window.refreshAllWeeklyProjSelects === 'function') window.refreshAllWeeklyProjSelects();
    if (typeof window.refreshAllWeeklyTaskSelects === 'function') window.refreshAllWeeklyTaskSelects();
    renderWeeklyReports();

    // 3. 背景同步寫入雲端資料庫
    for (let pId in projectUpdates) {
      await updateDoc(doc(db, "projects", pId), { tasks: projectUpdates[pId] });
    }
    for (let aId of adhocUpdates) {
      await updateDoc(doc(db, "ad_hoc_events", aId), { reportedCompleted: false });
    }
    await deleteDoc(doc(db, "weekly_reports", id));

    alert("✅ 週報已刪除！該週報內的細項與事件已即時解除鎖定，可直接點選。");
  } catch (err) {
    console.error("刪除週報失敗：", err);
    alert("刪除失敗：" + err.message);
  }
};

window.openWeeklyModal = (id) => {
  currentWeeklyReportId = id; 
  const report = allWeeklyData.find(w => w.id === id); 
  if (!report) return;
  
  let leaveTag = '';
  if (report.leaveType === 'leave') leaveTag = `<span class="pill pill-danger" style="margin-left:12px;">📌 原因：請假</span>`;
  else if (report.leaveType === 'other') leaveTag = `<span class="pill pill-warning" style="margin-left:12px;">📌 原因：${report.leaveReason}</span>`;

  const days = ['日', '一', '二', '三', '四', '五', '六'];
  let fillTimeStr = '-';
  if (report.createdAt) {
    const d = report.createdAt.toDate();
    const yyyy = d.getFullYear(); 
    const mm = d.getMonth() + 1; 
    const dd = d.getDate();
    let hours = d.getHours(); 
    let ampm = hours >= 12 ? '下午' : '上午';
    hours = hours % 12; 
    hours = hours ? hours : 12; 
    let minutes = String(d.getMinutes()).padStart(2, '0'); 
    let seconds = String(d.getSeconds()).padStart(2, '0');
    fillTimeStr = `${yyyy}/${mm}/${dd} ${ampm}${hours}:${minutes}:${seconds} (${days[d.getDay()]})`;
  }

let contentHtml = `<div style="margin-bottom:10px;"><div style="font-weight:bold; margin-bottom:2px;">${report.ownerName} 的工作週報</div><div style="color:var(--text-muted); display:flex; align-items:center;">填寫時間：${fillTimeStr} ${leaveTag}</div></div>`;
  
  if (report.items && report.items.length > 0) {
    report.items.forEach((item) => { 
      const pId = item.projectId || item.projId;
      let icon = pId === 'SPECIAL_ADHOC' ? '📝' : (pId === 'SPECIAL_OTHER' ? '📌' : '🗂️');
      
      let cleanProjName = (item.projectName || '').replace(/^[👥📝📌🗂️\s]+/g, '').trim();
      let cleanTaskName = (item.taskName || '').replace(/^[📌\s]+/g, '').replace(/\s*\(\d+%\)\s*$/, '').trim();

      let progBadgeHtml = '';
      if (pId && pId !== 'SPECIAL_ADHOC' && pId !== 'SPECIAL_OTHER') {
        let progVal = item.progress;
        if (progVal === undefined || progVal === null) {
          const projObj = allProjectsData.find(p => p.id === pId);
          const taskObj = projObj?.tasks?.[parseInt(item.taskId)];
          if (taskObj) progVal = parseInt(taskObj.progress) || 0;
        }
        if (progVal !== undefined && progVal !== null) {
          progBadgeHtml = `<span style="color: #9333ea; font-weight: 800; margin-left: 6px;">(${progVal}%)</span>`;
        }
      }

      let taskHtml = cleanTaskName 
        ? `<span style="color: #cbd5e1; margin: 0 6px;">｜</span><span style="color: #1e293b; font-weight: 600;">📌 ${cleanTaskName}${progBadgeHtml}</span>` 
        : '';
      
      // 清除頭尾多餘空白與空段落標籤 (<p><br></p>)
      let rawContent = (item.content || '').replace(/^(<p><br><\/p>|\s)+|(<p><br><\/p>|\s)+$/gi, '').trim();
      let isHtml = /<[a-z][\s\S]*>/i.test(rawContent);
      let renderHtml = isHtml 
        ? rawContent 
        : rawContent.split('\n').map(line => line.trimStart()).join('\n').trim();

      contentHtml += `
        <div style="display:flex; flex-direction:column; gap:6px; margin-bottom: 8px; padding: 10px 14px; background: #f8fafc; border: 1px solid var(--border); border-radius: 8px;">
          <!-- 🌟 上半部：主專案與細項水平並排，收緊底部間距 -->
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:4px; padding-bottom: 6px; border-bottom: 1px dashed var(--border-light); text-align: left; line-height: 1.4;">
            <span style="font-weight:700; color:var(--primary);">${icon} ${cleanProjName}</span>
            ${taskHtml}
          </div>
          <!-- 🌟 下半部：進度說明去除預設 min-height 與多餘上下留白 -->
          <div style="width: 100%; text-align: left; color: #1e293b;" class="ql-snow">
            <div class="ql-editor" style="padding: 0 !important; min-height: 0 !important; height: auto !important; font-size: inherit; line-height: 1.5; border: none; word-break: break-word; ${!isHtml ? 'white-space: pre-wrap;' : ''}">${renderHtml}</div>
          </div>
        </div>
      `; 
    });
  } else if (report.content) {
    contentHtml += `<div style="padding: 12px; white-space:pre-wrap; background: #f8fafc; border-radius: 8px; line-height:1.6;">${report.content}</div>`;
  } else {
    contentHtml += `<div style="padding: 16px; color:var(--text-muted); background: #f8fafc; border-radius: 8px; text-align:center;">(本日無填寫專案進度)</div>`;
  }
  
  document.getElementById('weekly-detail-content').innerHTML = contentHtml;

  const btnSup = document.getElementById('btn-supervisor-note'); 
  const btnTop = document.getElementById('btn-topmanager-note');
  btnSup.style.display = 'none'; 
  btnTop.style.display = 'none';
  const ownerUser = allUsersList.find(u => u.uid === report.ownerId);
  const isDirectSupervisor = ownerUser && (ownerUser.supervisorId === auth.currentUser.uid);
  const isTopManager = currentUserData.role === 'top_manager' || currentUserData.role === 'admin'; 
  if (isDirectSupervisor && !report.supervisorNoted) btnSup.style.display = 'inline-block';
  if (isTopManager && !report.topManagerNoted) btnTop.style.display = 'inline-block';
  document.getElementById('weekly-detail-modal').classList.add('active');
};

window.closeWeeklyModal = () => document.getElementById('weekly-detail-modal').classList.remove('active');

window.markWeeklyNoted = async (type) => {
  if (!currentWeeklyReportId) return; 
  const report = allWeeklyData.find(w => w.id === currentWeeklyReportId);
  if (!report) return;

  const updateData = {};
  if (type === 'supervisor') updateData.supervisorNoted = true; 
  if (type === 'top_manager') updateData.topManagerNoted = true;
  
  // 🌟 1. 更新週報已閱狀態
  await updateDoc(doc(db, "weekly_reports", currentWeeklyReportId), updateData);

  // 🌟 2. 核心調整：主管點閱後，才將此週報內「已完成」的專案細項與事件正式鎖定 (避免日後重複填寫)
  const projectUpdates = {};
  const adhocUpdates = [];

  (report.items || []).forEach(item => {
    if (item.projectId === 'SPECIAL_OTHER') return;

    if (item.projectId === 'SPECIAL_ADHOC') {
      const evt = allAdHocData.find(a => a.id === item.taskId);
      if (evt && evt.isCompleted && !evt.reportedCompleted) {
        adhocUpdates.push(item.taskId);
      }
      return;
    }

    const p = allProjectsData.find(x => x.id === item.projectId);
    if (p && p.tasks) {
      const tIndex = parseInt(item.taskId);
      if (p.tasks[tIndex] && p.tasks[tIndex].isCompleted && !p.tasks[tIndex].reportedCompleted) {
        if (!projectUpdates[p.id]) projectUpdates[p.id] = [...p.tasks];
        projectUpdates[p.id][tIndex].reportedCompleted = true;
      }
    }
  });

  for (let pId in projectUpdates) {
    await updateDoc(doc(db, "projects", pId), { tasks: projectUpdates[pId] });
  }
  for (let aId of adhocUpdates) {
    await updateDoc(doc(db, "ad_hoc_events", aId), { reportedCompleted: true });
  }

  closeWeeklyModal(); 
  alert('已成功標記為 Noted (已閱)！該週報已鎖定，所屬已完成項目不再重複列出。');
};

function loadMyCalendarTodos(myUid) {
  const q = query(collection(db, "calendar_todos"), where("ownerId", "==", myUid));
  onSnapshot(q, (snapshot) => {
    myCalendarTodos = [];
    snapshot.forEach(docSnap => {
      myCalendarTodos.push({ id: docSnap.id, ...docSnap.data() });
    });
    renderCalendar();
    if (activeCalDateStr) renderCalTodosModal(activeCalDateStr);
  }, (err) => {
    console.error("載入行事曆失敗:", err);
  });
}

function initCalendarSelectors() {
  const ySel = document.getElementById("cal-year-select");
  const mSel = document.getElementById("cal-month-select");
  if (!ySel || !mSel) return;

  ySel.innerHTML = "";
  const currentY = new Date().getFullYear();
  for (let y = currentY - 5; y <= currentY + 5; y++) {
    ySel.innerHTML += `<option value="${y}" ${y === calCurrentYear ? 'selected' : ''}>${y} 年</option>`;
  }

  mSel.innerHTML = "";
  for (let m = 0; m < 12; m++) {
    mSel.innerHTML += `<option value="${m}" ${m === calCurrentMonth ? 'selected' : ''}>${m + 1} 月</option>`;
  }
}

window.onCalSelectChange = () => {
  calCurrentYear = parseInt(document.getElementById("cal-year-select").value);
  calCurrentMonth = parseInt(document.getElementById("cal-month-select").value);
  renderCalendar();
};

window.changeCalMonth = (delta) => {
  calCurrentMonth += delta;
  if (calCurrentMonth > 11) {
    calCurrentMonth = 0;
    calCurrentYear++;
  } else if (calCurrentMonth < 0) {
    calCurrentMonth = 11;
    calCurrentYear--;
  }
  initCalendarSelectors();
  renderCalendar();
};

window.jumpCalToday = () => {
  const today = new Date();
  calCurrentYear = today.getFullYear();
  calCurrentMonth = today.getMonth();
  initCalendarSelectors();
  renderCalendar();
};

function renderCalendar() {
  const grid = document.getElementById("calendar-grid");
  if (!grid) return;
  grid.innerHTML = "";

  const firstDayIndex = new Date(calCurrentYear, calCurrentMonth, 1).getDay();
  const lastDate = new Date(calCurrentYear, calCurrentMonth + 1, 0).getDate();
  const prevMonthLastDate = new Date(calCurrentYear, calCurrentMonth, 0).getDate();

  const today = new Date();
  const todayStr = formatDateSafe(today);

  for (let i = firstDayIndex - 1; i >= 0; i--) {
    const dNum = prevMonthLastDate - i;
    const prevM = calCurrentMonth === 0 ? 12 : calCurrentMonth;
    const prevY = calCurrentMonth === 0 ? calCurrentYear - 1 : calCurrentYear;
    const dStr = `${prevY}-${String(prevM).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
    grid.appendChild(createCalCellNode(dNum, dStr, true, todayStr, myCalendarTodos));
  }

  for (let d = 1; d <= lastDate; d++) {
    const dStr = `${calCurrentYear}-${String(calCurrentMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    grid.appendChild(createCalCellNode(d, dStr, false, todayStr, myCalendarTodos));
  }

  const totalCells = firstDayIndex + lastDate;
  const remaining = (7 - (totalCells % 7)) % 7;
  for (let n = 1; n <= remaining; n++) {
    const nextM = calCurrentMonth === 11 ? 1 : calCurrentMonth + 2;
    const nextY = calCurrentMonth === 11 ? calCurrentYear + 1 : calCurrentYear;
    const dStr = `${nextY}-${String(nextM).padStart(2, '0')}-${String(n).padStart(2, '0')}`;
    grid.appendChild(createCalCellNode(n, dStr, true, todayStr, myCalendarTodos));
  }
}

function createCalCellNode(dayNum, dateStr, isOtherMonth, todayStr, userTodos) {
  const cell = document.createElement("div");
  cell.className = `cal-cell ${isOtherMonth ? 'other-month' : ''} ${dateStr === todayStr ? 'today' : ''}`;

  const monthDayStr = dateStr.substring(5);
  const dayOfWeek = new Date(dateStr).getDay();
  const isWeekend = (dayOfWeek === 0 || dayOfWeek === 6);
  
  const holidayName = taiwanHolidayMap[monthDayStr] || null;
  const isHoliday = !!holidayName;

  if (isHoliday || isWeekend) cell.classList.add("holiday");

  let holidayBadgeHtml = holidayName ? `<span class="cal-holiday-tag" title="${holidayName}">${holidayName}</span>` : '';
  let html = `<div style="display:flex; align-items:center;"><div class="cal-date-num">${dayNum}</div>${holidayBadgeHtml}</div>`;

  const dayTodos = userTodos.filter(t => t.date === dateStr);
  if (dayTodos.length > 0) {
    html += `<div class="cal-todo-preview-list">`;
    dayTodos.slice(0, 3).forEach(todo => {
      const isDone = todo.isCompleted ? 'completed' : '';
      html += `<div class="cal-todo-pill ${isDone}" style="color:${todo.color || '#0f172a'};">${todo.title}</div>`;
    });
    if (dayTodos.length > 3) {
      html += `<div style="color:var(--text-muted); text-align:right;">+${dayTodos.length - 3} 則...</div>`;
    }
    html += `</div>`;
  }

  cell.innerHTML = html;
  cell.onclick = () => openCalDateModal(dateStr);
  return cell;
}

window.openCalDateModal = (dateStr) => {
  activeCalDateStr = dateStr;
  const parts = dateStr.split('-');
  document.getElementById("cal-modal-date-title").innerText = `${parts[0]}年${parseInt(parts[1])}月${parseInt(parts[2])}日`;
  document.getElementById("cal-add-todo-box").style.display = "none";
  renderCalTodosModal(dateStr);
  document.getElementById("cal-todo-modal").classList.add("active");
};

window.closeCalTodoModal = () => {
  document.getElementById("cal-todo-modal").classList.remove("active");
  activeCalDateStr = null;
};

window.toggleAddTodoInput = () => {
  const box = document.getElementById("cal-add-todo-box");
  const isHidden = box.style.display === "none";
  box.style.display = isHidden ? "block" : "none";
  if (isHidden) {
    document.getElementById("cal-new-todo-text").value = "";
    document.getElementById("cal-new-todo-text").focus();
  }
};

window.submitCalendarTodo = async () => {
  const text = document.getElementById("cal-new-todo-text").value.trim();
  const color = document.getElementById("cal-new-todo-color").value;
  if (!text) return alert("請填寫待辦事項內容！");
  if (!activeCalDateStr) return;

  const myUid = auth.currentUser?.uid;
  if (!myUid) return alert("尚未登入帳號！");

  try {
    await addDoc(collection(db, "calendar_todos"), {
      date: activeCalDateStr,
      title: text,
      color: color,
      isCompleted: false,
      ownerId: myUid,
      createdAt: serverTimestamp()
    });
    document.getElementById("cal-new-todo-text").value = "";
    document.getElementById("cal-add-todo-box").style.display = "none";
  } catch (err) {
    alert("新增失敗: " + err.message);
  }
};

function renderCalTodosModal(dateStr) {
  const myUid = auth.currentUser?.uid;
  const dayTodos = myCalendarTodos.filter(t => t.date === dateStr && t.ownerId === myUid);

  const uncompletedList = document.getElementById("cal-uncompleted-list");
  const completedList = document.getElementById("cal-completed-list");
  if (!uncompletedList || !completedList) return;

  uncompletedList.innerHTML = "";
  completedList.innerHTML = "";

  const uncompleted = dayTodos.filter(t => !t.isCompleted);
  const completed = dayTodos.filter(t => t.isCompleted);

  document.getElementById("cal-uncompleted-count").innerText = uncompleted.length;
  document.getElementById("cal-completed-count").innerText = completed.length;

  // 🌟 動態判斷目前選擇的字級（小 / 中 / 大）
  const currentSize = localStorage.getItem('desktop-font-size') || 'sm';
  let itemFontSize = "15px";
  let checkScale = "1.1";
  let itemPadding = "8px 12px";

  if (currentSize === 'md') {
    itemFontSize = "18px";      // 選「中」時字體放大到 18px
    checkScale = "1.35";        // 方框放大
    itemPadding = "12px 16px";
  } else if (currentSize === 'lg') {
    itemFontSize = "22px";      // 選「大」時字體放大到 22px
    checkScale = "1.6";         // 方框大幅放大
    itemPadding = "15px 18px";
  }

  // 1. 產生未完成事項清單
  if (uncompleted.length === 0) {
    uncompletedList.innerHTML = `<div style="color:var(--text-muted); padding:8px 0; font-size:${itemFontSize};">尚無未完成事項</div>`;
  } else {
    uncompleted.forEach(todo => {
      const div = document.createElement("div");
      div.className = "cal-todo-item";
      div.style.cssText = `padding: ${itemPadding} !important; margin-bottom: 6px; display: flex; align-items: center; justify-content: space-between;`;
      div.innerHTML = `
        <label style="display:flex; align-items:center; gap:12px; cursor:pointer; flex:1; margin:0;">
          <input type="checkbox" onchange="toggleCalTodoStatus('${todo.id}', true)" style="transform: scale(${checkScale}); cursor: pointer; margin: 0 4px;">
          <span style="color:${todo.color || '#0f172a'}; font-weight:600; font-size:${itemFontSize} !important; line-height: 1.4; word-break: break-all;">${todo.title}</span>
        </label>
        <button class="btn-close" style="color:var(--text-muted); font-size:${itemFontSize}; padding: 0 8px; cursor:pointer;" onclick="deleteCalendarTodo('${todo.id}')">×</button>
      `;
      uncompletedList.appendChild(div);
    });
  }

  // 2. 產生已完成事項清單
  if (completed.length === 0) {
    completedList.innerHTML = `<div style="color:var(--text-muted); padding:8px 0; font-size:${itemFontSize};">尚無已完成事項</div>`;
  } else {
    completed.forEach(todo => {
      const div = document.createElement("div");
      div.className = "cal-todo-item done";
      div.style.cssText = `padding: ${itemPadding} !important; margin-bottom: 6px; display: flex; align-items: center; justify-content: space-between;`;
      div.innerHTML = `
        <label style="display:flex; align-items:center; gap:12px; cursor:pointer; flex:1; margin:0;">
          <input type="checkbox" checked onchange="toggleCalTodoStatus('${todo.id}', false)" style="transform: scale(${checkScale}); cursor: pointer; margin: 0 4px;">
          <span style="color:${todo.color || '#0f172a'}; font-size:${itemFontSize} !important; line-height: 1.4; word-break: break-all;">${todo.title}</span>
        </label>
        <button class="btn-close" style="color:var(--text-muted); font-size:${itemFontSize}; padding: 0 8px; cursor:pointer;" onclick="deleteCalendarTodo('${todo.id}')">×</button>
      `;
      completedList.appendChild(div);
    });
  }

  completedList.style.display = showCompletedTodos ? "flex" : "none";
}

window.toggleCalTodoStatus = async (id, isDone) => {
  try {
    await updateDoc(doc(db, "calendar_todos", id), { isCompleted: isDone });
  } catch (err) {
    alert("更新狀態失敗: " + err.message);
  }
};

window.deleteCalendarTodo = async (id) => {
  if (confirm("確定刪除此待辦事項？")) {
    try {
      await deleteDoc(doc(db, "calendar_todos", id));
    } catch (err) {
      alert("刪除失敗: " + err.message);
    }
  }
};

window.toggleCompletedTodosView = () => {
  showCompletedTodos = !showCompletedTodos;
  document.getElementById("cal-completed-list").style.display = showCompletedTodos ? "flex" : "none";
  document.getElementById("cal-toggle-completed-text").innerText = showCompletedTodos ? "隱藏 ▲" : "展開 ▼";
};

window.switchOrgView = (viewType) => {
  const chartContainer = document.getElementById("org-chart-view-container");
  const tableContainer = document.getElementById("org-table-view-container");
  const btnChart = document.getElementById("btn-view-org-chart");
  const btnTable = document.getElementById("btn-view-org-table");

  if (viewType === 'chart') {
    chartContainer.style.display = "block";
    tableContainer.style.display = "none";
    btnChart.classList.add("active");
    btnTable.classList.remove("active");
    renderOrgChart();
  } else {
    chartContainer.style.display = "none";
    tableContainer.style.display = "block";
    btnTable.classList.add("active");
    btnChart.classList.remove("active");
  }
};

function renderOrgChart() {
  const container = document.getElementById("org-chart-view-container");
  if (!container) return;
  container.innerHTML = "";

  const mainWrapper = document.createElement("div");
  mainWrapper.className = "org-dept-container";

  const roleTiers = [
    { key: "top_manager", label: "👑 最高級主管 / 管理員", roles: ["top_manager", "admin"] },
    { key: "senior_manager", label: "👔 高級主管", roles: ["senior_manager"] },
    { key: "manager", label: "👔 主管", roles: ["manager"] },
    { key: "assistant_manager", label: "💼 副主管", roles: ["assistant_manager"] },
    { key: "staff", label: "👥 部門人員", roles: ["staff"] }
  ];

  // 🌟 1. 新增這段：把系統預設清單跟所有人員實際掛的部門合併，並去除重複
  const allActiveDepts = Array.from(new Set([
    ...departmentList,
    ...allUsersList.map(u => u.dept || "設計部")
  ]));

  // 🌟 2. 將原本的 departmentList 改用合併後的 allActiveDepts 執行迴圈
  allActiveDepts.forEach(dept => {
    const deptUsers = allUsersList.filter(u => (u.dept || "設計部") === dept);
    if (deptUsers.length === 0) return;

    let tierHtml = "";
    roleTiers.forEach(tier => {
      const tierMembers = deptUsers.filter(u => tier.roles.includes(u.role));
      if (tierMembers.length === 0) return;

      let memberCardsHtml = "";
      tierMembers.forEach(u => {
        const supUser = allUsersList.find(x => x.uid === u.supervisorId);
        const isMgr = ["top_manager", "senior_manager", "manager"].includes(tier.key);
        const supText = supUser ? `直屬: ${supUser.name}` : "直屬: 無";

        memberCardsHtml += `
          <div class="org-user-card ${isMgr ? 'is-mgr' : ''}" onclick="openEditModal('${u.uid}')" title="點擊編輯 ${u.name || '人員'} 的資訊">
            <div class="org-card-avatar-sm ${isMgr ? 'mgr' : ''}">${(u.name || 'U').charAt(0).toUpperCase()}</div>
            <div class="org-card-text">
              <div class="org-card-user-name">${u.name || '未命名'} <small style="font-weight:normal; color:#64748b;">(${roleNames[u.role] || u.role})</small></div>
              <div class="org-card-sup-name">${supText}</div>
            </div>
          </div>
        `;
      });

      tierHtml += `
        <div class="org-role-tier">
          <div class="org-role-label">${tier.label}</div>
          <div class="org-member-cards">${memberCardsHtml}</div>
        </div>
      `;
    });

    const deptBlock = document.createElement("div");
    deptBlock.className = "org-dept-block";
    deptBlock.innerHTML = `
      <div class="org-dept-header">
        <div class="org-dept-title">
          <span>🏢</span>
          <span>${dept}</span>
        </div>
        <span style="font-weight:600; background:#f1f5f9; color:#475569; padding:2px 8px; border-radius:12px;">共 ${deptUsers.length} 人</span>
      </div>
      <div class="org-hierarchy-grid">
        ${tierHtml}
      </div>
    `;

    mainWrapper.appendChild(deptBlock);
  });

  container.appendChild(mainWrapper);
}

let currentEditData = {};

window.openGeneralEdit = (type, id, extra) => {
  let isAuthorized = false;

  if (type === 'project' || type === 'task') {
    const p = allProjectsData.find(x => x.id === id);
    if (p) {
      if (currentUserData.role === 'admin' || currentUserData.canEdit) {
        isAuthorized = true;
      }
      
      if (type === 'task') {
        const t = p.tasks[extra];
        let tCreatedTime = t.createdAt || (p.createdAt && typeof p.createdAt.toMillis === 'function' ? p.createdAt.toMillis() : Date.now());
        
        let tInGrace = true;
        if (t.isSubProjectTask && !t.name.includes("簽核流程")) {
            if (t.datesSetAt) {
                tInGrace = ((Date.now() - t.datesSetAt) / (1000 * 60 * 60 * 24)) <= 14;
            } else {
                tInGrace = true;
            }
        } else {
            tInGrace = ((Date.now() - tCreatedTime) / (1000 * 60 * 60 * 24)) <= 7;
        }

        let isMyTask = (auth.currentUser.uid === (t.assigneeId || p.ownerId));
        let isProjOwner = (p.ownerId === auth.currentUser.uid);

        if ((isProjOwner || isMyTask) && tInGrace) isAuthorized = true;
      } else if (type === 'project') {
        let isProjOwner = (p.ownerId === auth.currentUser.uid);
        if (isProjOwner && isWithin7DaysGracePeriod(p)) isAuthorized = true;
      }
    }
  } else if (type === 'weekly') {
    const w = allWeeklyData.find(x => x.id === id);
    if ((currentUserData.role === 'admin' || currentUserData.canEdit) || (w && w.ownerId === auth.currentUser.uid && isWeeklyReportEditable(w))) {
      isAuthorized = true;
    }
  } else if (type === 'adhoc') {
    const a = allAdHocData.find(x => x.id === id);
    if (a) {
      let createdTime = a.createdAt && typeof a.createdAt.toMillis === 'function' ? a.createdAt.toMillis() : Date.now();
      let inGracePeriod = ((Date.now() - createdTime) / (1000 * 60 * 60 * 24)) <= 7;
      let isOwner = (a.ownerId === auth.currentUser.uid);

      if (currentUserData.role === 'admin' || currentUserData.canEdit || (isOwner && inGracePeriod)) {
        isAuthorized = true;
      }
    }
  }

  if (!isAuthorized) {
    return alert("權限不足：您無法編輯此資料 (可能已超過 7 天寬限期)！");
  }

  currentEditData = { type, id, extra };
  const form = document.getElementById("general-edit-form"); 
  form.innerHTML = "";

  if (type === 'project') {
    const p = allProjectsData.find(x => x.id === id);
    document.getElementById("general-edit-title").innerText = "編輯主專案資訊";

    // 🌟 1. 權限判斷：只有「系統管理員」與「最高級主管」才可更換負責人
    const isAdminOrTop = (currentUserData.role === 'admin' || currentUserData.role === 'top_manager');
    let ownerSelectHtml = "";

    // 🌟 2. 若為主管/管理員，動態產生負責人下拉選單
    if (isAdminOrTop) {
      let ownerOptions = "";
      allUsersList.forEach(u => {
        // 預設選中專案目前的開案者
        const isSel = (u.uid === p.ownerId) ? "selected" : "";
        ownerOptions += `<option value="${u.uid}" ${isSel}>${u.name} (${u.dept || '設計部'} - ${roleNames[u.role] || u.role})</option>`;
      });

      ownerSelectHtml = `
        <div class="form-group" style="margin-top:12px; background:#eff6ff; padding:10px 12px; border-radius:6px; border:1px solid #bfdbfe;">
          <label class="form-label" style="font-weight:bold; color:#1d4ed8; margin-bottom:4px;">👑 變更專案負責人 (開案者 - 主管專用)</label>
          <select id="edit-val-proj-owner" class="input-control" style="font-weight:bold; background:#fff; cursor:pointer;">
            ${ownerOptions}
          </select>
          <div style="font-size:11px; color:#3b82f6; margin-top:4px;">* 變更後此專案之開案人擁有權將正式移交至該同仁名下。</div>
        </div>
      `;
    }

    // 🌟 3. 產生瀏覽部門勾選框清單
    let collabHtml = `<div class="form-group" style="margin-top:12px;"><label class="form-label">開放瀏覽 (可複選)</label><div style="display:flex; flex-wrap:wrap; gap:10px; padding:4px 0;">`;
    departmentList.forEach(dept => {
      const isChecked = (p.collaborators || []).includes(dept) ? 'checked' : '';
      collabHtml += `<label style="display:flex; align-items:center; gap:6px; cursor:pointer; font-size:13px;"><input type="checkbox" name="edit_collab" value="${dept}" ${isChecked}> <span>${dept}</span></label>`;
    });
    collabHtml += `</div></div>`;
    
    // 🌟 4. 組裝注入彈窗表單
    form.innerHTML = `
      <div class="form-group">
        <label class="form-label">專案名稱</label>
        <input type="text" id="edit-val-proj-title" class="input-control" value="${p.title}">
      </div>
      ${ownerSelectHtml}
      ${collabHtml}
    `;
  } else if (type === 'task') {
    const proj = allProjectsData.find(p => p.id === id); 
    const task = proj.tasks[extra];
    const taskDays = getWorkingDays(task.start, task.end);
    document.getElementById("general-edit-title").innerText = "編輯專案細項";

    // 🌟 判斷是否為採購子專案任務
    const isProcureSubProject = (proj.tasks || []).some(t => 
      t.isSubProjectTask && t.parentSubProject === task.parentSubProject && t.name?.includes("簽核送審")
    );
    const isStartLocked = task.name?.includes("簽核送審") || (task.isSubProjectTask && isProcureSubProject);

    // 🌟 自動過濾掉名稱中的 [子專案名稱] 前綴，讓編輯時只顯示純細項名稱
    let cleanTaskName = task.name || '';
    if (task.isSubProjectTask && task.parentSubProject) {
        cleanTaskName = cleanTaskName.replace(`[${task.parentSubProject}] `, '');
    }

    // 🌟 開始日期框：統一高度 38px
    const startFieldHtml = isStartLocked 
      ? `<input type="date" id="edit-val-start" class="input-control" value="${task.start}" disabled style="background:#f1f5f9; color:#64748b; cursor:not-allowed; width: 100%; height: 38px; box-sizing: border-box; margin: 0;" title="採購細項開始日期已鎖定連動，禁止手動修改">`
      : `<input type="date" id="edit-val-start" class="input-control" value="${task.start}" style="width: 100%; height: 38px; box-sizing: border-box; margin: 0;" onchange="onTaskStartChange(this, 'edit-val-end')">`;

    const lockHint = isStartLocked 
      ? `<div style="font-size:11px; color:#dc2626; margin-top:4px; line-height: 1.3;">* 開始日期已依送審結果鎖定，僅可修改天數與結束日</div>`
      : ``;

    form.innerHTML = `
      <div style="margin-bottom: 16px;">
        <label class="form-label" style="display: block; margin-bottom: 6px; font-weight: 600;">細項名稱</label>
        <input type="text" id="edit-val-name" class="input-control" value="${cleanTaskName}">
      </div>

      <!-- 🌟 單一 CSS Grid：同時管理標籤與輸入框，徹底解決對齊與間距 -->
      <div style="display: grid; grid-template-columns: 1fr 80px 1fr; gap: 6px 16px; margin-bottom: 16px;">
        
        <!-- 第一列：標籤 (align-self: end 保證底部文字基準線切齊) -->
        <div style="align-self: end;"><label class="form-label" style="margin: 0; font-weight: 600;">開始日期</label></div>
        <div style="align-self: end; text-align: center;"><label class="form-label" style="margin: 0; font-weight: 600;">天數</label></div>
        <div style="align-self: end;"><label class="form-label" style="margin: 0; font-weight: 600;">結束日期</label></div>

        <!-- 第二列：輸入框 (全部綁定 height: 38px 保證實體高度一致) -->
        <div style="min-width: 0;">
          ${startFieldHtml.trim()}
          ${lockHint}
        </div>
        <div style="min-width: 0;">
          <input type="number" min="1" max="999" id="edit-val-days" class="input-control task-days" value="${taskDays}" 
                 style="text-align: center; width: 100%; height: 38px; padding: 0 4px; box-sizing: border-box; margin: 0;" 
                 oninput="onTaskDaysChange(this, 'edit-val-start', 'edit-val-end')">
        </div>
        <div style="min-width: 0;">
          <input type="date" id="edit-val-end" class="input-control" value="${task.end}" min="${task.start}" 
                 style="width: 100%; height: 38px; box-sizing: border-box; margin: 0;" 
                 onchange="onTaskEndChange(this, 'edit-val-start', 'edit-val-days')">
        </div>
      </div>
    `;
  } else if (type === 'adhoc') {
    const adhoc = allAdHocData.find(a => a.id === id);
    if (!adhoc) return alert("找不到該事件紀錄！");

    document.getElementById("general-edit-title").innerText = "編輯事件紀錄";

    form.innerHTML = `
      <div class="form-group"><label class="form-label">事項名稱</label><input type="text" id="edit-val-title" class="input-control" value="${adhoc.title}"></div>
      <div class="form-group"><label class="form-label">開始日期</label><input type="date" id="edit-val-start" class="input-control" value="${adhoc.startDate || ''}"></div>
      <div class="form-group">
        <label class="form-label">原因說明</label>
        <div id="edit-val-reason-container" style="background:#fff; min-height:120px;"></div>
      </div>
    `;

    // 🌟 實例化 Quill 編輯器並帶入原有的說明內容
    setTimeout(() => {
      const container = document.getElementById('edit-val-reason-container');
      if (container && !container.classList.contains('ql-container')) {
        window.editAdhocQuill = new Quill('#edit-val-reason-container', {
          modules: { toolbar: toolbarOptions },
          theme: 'snow',
          placeholder: '請填寫原因說明 (Enter 換行)...'
        });
      }
      if (window.editAdhocQuill) {
        window.editAdhocQuill.root.innerHTML = adhoc.reason || '';
      }
    }, 60);

  } else if (type === 'weekly') {
    const weekly = allWeeklyData.find(w => w.id === id);
    document.getElementById("general-edit-title").innerText = "編輯週報內容";
    
    let html = `<div style="display:flex; flex-direction:column; gap:12px; max-height:400px; overflow-y:auto;">`;
    const userProjects = allProjectsData.filter(p => {
        if (p.ownerId === weekly.ownerId) return true;
        if (p.tasks && p.tasks.some(t => t.assigneeId === weekly.ownerId)) return true;
        return false;
    });

    if (weekly.items && weekly.items.length > 0) {
      weekly.items.forEach((item, idx) => {
        let projOptions = `<option value="">-- 請選擇專案/事件/其他 --</option>`;
        userProjects.forEach(p => {
          projOptions += `<option value="${p.id}" ${p.id === item.projectId ? 'selected' : ''}>${p.title}</option>`;
        });
        
        projOptions += `<option value="SPECIAL_ADHOC" ${item.projectId === 'SPECIAL_ADHOC' ? 'selected' : ''}>📝 事件紀錄</option>`;
        projOptions += `<option value="SPECIAL_OTHER" ${item.projectId === 'SPECIAL_OTHER' ? 'selected' : ''}>📌 其他</option>`;

        const activeProj = allProjectsData.find(p => p.id === item.projectId);
        let taskOptions = `<option value="">-- 請選擇細項 --</option>`;
        
        let taskDisplay = 'block';
        if (item.projectId === 'SPECIAL_OTHER') {
          taskOptions = `<option value="">-- 無需細項 --</option>`;
          taskDisplay = 'none';
        } else if (item.projectId === 'SPECIAL_ADHOC') {
          const myAdHocs = window.getAvailableAdHocEvents();
          const currentAdHoc = allAdHocData.find(a => a.id === item.taskId);
          if (currentAdHoc && !myAdHocs.find(a => a.id === currentAdHoc.id)) {
             myAdHocs.push(currentAdHoc); 
          }
          myAdHocs.forEach(a => {
            taskOptions += `<option value="${a.id}" ${a.id === item.taskId ? 'selected' : ''}>${a.title}</option>`;
          });
        } else {
          if (activeProj && activeProj.tasks) {
            activeProj.tasks.forEach((t, tIdx) => {
              taskOptions += `<option value="${tIdx}" ${String(tIdx) === String(item.taskId) ? 'selected' : ''}>${t.name}</option>`;
            });
          }
        }

        html += `
          <div class="form-group" style="padding:12px; background:#f8fafc; border:1px solid var(--border); border-radius:8px; margin-bottom:0;">
            <div class="form-row" style="margin-bottom:8px;">
              <div class="form-group" style="flex:1; margin-bottom:0;">
                <label class="form-label">主專案 / 類別</label>
                <select id="edit-weekly-proj-${idx}" class="input-control" style="padding:6px 8px;" onchange="onEditWeeklyProjChange(${idx})">${projOptions}</select>
              </div>
              <div class="form-group" style="flex:1; margin-bottom:0;">
                <select id="edit-weekly-task-${idx}" class="input-control" style="padding:6px 8px; margin-top:20px; display:${taskDisplay};" onchange="onEditWeeklyTaskChange(${idx})">${taskOptions}</select>
              </div>
            </div>
            <label class="form-label">進度說明</label>
            <textarea id="edit-val-item-${idx}" class="input-control" rows="3">${item.content}</textarea>
          </div>
        `;
      });
    } else {
      html += `<div style="color:var(--text-muted); text-align:center; padding: 20px;">無可編輯的專案進度項目</div>`;
    }
    html += `</div>`;
    form.innerHTML = html;
  }
  
  const modal = document.getElementById("general-edit-modal");
  const modalBox = modal.querySelector('.modal-box');
  if (modalBox) {
    if (type === 'weekly') {
      modalBox.style.width = "90vw";
      modalBox.style.maxWidth = "800px";
    } else {
      modalBox.style.width = "";     
      modalBox.style.maxWidth = "";   
    }
  }
  modal.classList.add("active");
};

window.onEditWeeklyTaskChange = (idx) => {
  const pSel = document.getElementById(`edit-weekly-proj-${idx}`);
  const tSel = document.getElementById(`edit-weekly-task-${idx}`);
  const contentArea = document.getElementById(`edit-val-item-${idx}`);
  
  if (pSel && pSel.value === 'SPECIAL_ADHOC') {
     const eventId = tSel.value;
     if (eventId) {
        const evt = allAdHocData.find(e => e.id === eventId);
        if (evt && contentArea) {
           contentArea.value = evt.reason || '';
        }
     } else if (contentArea) {
        contentArea.value = '';
     }
  }
};

window.openTemplateEditor = (index) => {
    const tpl = projectTemplates[index];
    currentEditData = { type: 'template', id: index };
    document.getElementById("general-edit-title").innerText = `編輯模板：${tpl.name}`;

    let html = `
        <div class="form-group">
            <label class="form-label">模板名稱</label>
            <input type="text" id="edit-tpl-name" class="input-control" value="${tpl.name}">
        </div>
        <div class="form-group">
            <label class="form-label">預設任務/子專案配置</label>
            <div id="edit-tpl-tasks-container"></div>
            <div style="display:flex; gap:10px; margin-top:8px;">
                <button type="button" class="action-btn" onclick="addTemplateTaskRow()">➕ 新增模板細項</button>
                <button type="button" class="action-btn" onclick="addTemplateSubProjectRow()" style="border-color: #d97706; color: #d97706;">➕ 新增子專案</button>
            </div>
        </div>
    `;
    const form = document.getElementById("general-edit-form");
    form.innerHTML = html;

    const tplContainer = document.getElementById("edit-tpl-tasks-container");
    if (tpl.tasks && tpl.tasks.length > 0) {
        tpl.tasks.forEach(t => {
            if (!t.type || t.type === 'task') {
                tplContainer.appendChild(createTemplateTaskRow(t.name, t.start, t.days, t.end));
            } else if (t.type === 'subproject') {
                window.addTemplateSubProjectRow(t.name, t.assigneeId, t.subTasks);
            }
        });
    } else {
        tplContainer.appendChild(createTemplateTaskRow("", "", 1, ""));
    }

    const modal = document.getElementById("general-edit-modal");
    const modalBox = modal.querySelector('.modal-box');
    if (modalBox) {
        modalBox.style.width = "90vw";
        modalBox.style.maxWidth = "1000px";
    }
    
    modal.classList.add("active");
};

window.addTemplateTaskRow = () => {
    document.getElementById("edit-tpl-tasks-container").appendChild(createTemplateTaskRow("", "", 1, ""));
};

window.createTemplateTaskRow = (name, start, days, end) => {
    const div = document.createElement('div');
    div.className = "form-row tpl-task-row";
    div.style.marginBottom = "8px";
    div.innerHTML = `
        <div class="form-group" style="margin:0; flex:3;"><input type="text" class="input-control task-name" placeholder="細項名稱" value="${name}"></div>
        <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-start tpl-task-start" value="${start}" onchange="onTaskStartChange(this, null)"></div>
        <div class="form-group" style="margin:0; width:65px; flex-shrink:0;"><input type="number" min="1" class="input-control task-days tpl-task-days" value="${days||1}" placeholder="天數" title="工作天數" oninput="onTaskDaysChange(this, null, null)"></div>
        <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-end tpl-task-end" value="${end}" min="${start}" onchange="onTaskEndChange(this, null, null)"></div>
        <div style="display:flex; gap:4px; margin:0; flex-shrink:0; align-items:center;">
            <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, -1)" title="上移">↑</button>
            <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, 1)" title="下移">↓</button>
            <button type="button" class="action-btn danger" onclick="this.closest('.tpl-task-row').remove()" style="padding:8px 10px;">X</button>
        </div>
    `;
    return div;
};

window.onEditWeeklyProjChange = (idx) => {
  const pSel = document.getElementById(`edit-weekly-proj-${idx}`);
  const tSel = document.getElementById(`edit-weekly-task-${idx}`);
  const contentArea = document.getElementById(`edit-val-item-${idx}`);
  if (!pSel || !tSel) return;
  
  if (pSel.value === 'SPECIAL_OTHER') {
     tSel.style.display = 'none';
     tSel.innerHTML = '<option value="">-- 無需細項 --</option>';
     tSel.value = '';
     if (contentArea) contentArea.value = '';
     return;
  }
  
  tSel.style.display = 'block';
  
  if (pSel.value === 'SPECIAL_ADHOC') {
     tSel.innerHTML = '<option value="">-- 請選擇事件紀錄 --</option>';
     const availableAdHocs = window.getAvailableAdHocEvents();
     availableAdHocs.forEach(evt => {
        tSel.innerHTML += `<option value="${evt.id}">${evt.title}</option>`;
     });
     if (contentArea) contentArea.value = '';
     return;
  }
  
  tSel.innerHTML = '<option value="">-- 請選擇細項 --</option>';
  const proj = allProjectsData.find(p => p.id === pSel.value);
  if (proj && proj.tasks) {
    proj.tasks.forEach((t, tIdx) => {
      tSel.innerHTML += `<option value="${tIdx}">${t.name}</option>`;
    });
  }
};

// 🌟 關閉彈窗時恢復底部按鈕顯示
window.closeGeneralEditModal = () => {
    const modal = document.getElementById("general-edit-modal");
    modal.classList.remove("active");

    // 🌟 清除編輯器參照，確保下次點修改重新正確渲染
    window.editAdhocQuill = null;

    const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
      b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
    );
    const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
    if (defaultFooter) {
      defaultFooter.style.display = "";
    }

    const modalBox = modal.querySelector('.modal-box');
    if (modalBox) {
        modalBox.style.width = "";
        modalBox.style.maxWidth = "";
    }
};

window.saveGeneralEdit = async () => {
  const { type, id, extra } = currentEditData;

  try {
    // 🌟 1. 處理子專案名稱與指派人員修改 (支援卷宗動態聯動)
    if (type === 'subproject_edit') {
      const { projId, oldSubProjName, isAssigneeLocked, isDirectBossAssign } = currentEditData;
      const proj = allProjectsData.find(p => p.id === projId);
      if (!proj) return alert("找不到專案！");

      const newSubName = document.getElementById("edit-subproj-name")?.value.trim();
      const assigneeSelect = document.getElementById("edit-subproj-assignee");
      const newAssigneeId = assigneeSelect ? assigneeSelect.value : "";
      
      if (!newSubName) return alert("子專案名稱不可為空！");

      let newAssigneeName = proj.ownerName;
      let isNewAssigneeDossier = false;
      if (newAssigneeId) {
        const targetUser = allUsersList.find(u => u.uid === newAssigneeId);
        if (targetUser) {
           newAssigneeName = targetUser.name;
           isNewAssigneeDossier = targetUser.isDossier === true;
        }
      }

      let tasks = [...(proj.tasks || [])];
      let hasExistingApproval = false;
      let firstSubTaskIndex = -1;
      let oldAssigneeId = "";
      const ts = new Date().toLocaleString('zh-TW', { hour12: false });
      const myName = currentUserData.name || "人員";

      tasks.forEach((t, i) => {
        if (t.isSubProjectTask && (t.parentSubProject === oldSubProjName || t.name.includes(`[${oldSubProjName}]`))) {
          if (firstSubTaskIndex === -1) {
            firstSubTaskIndex = i;
            oldAssigneeId = t.assigneeId || "";
          }
          if (t.name.includes("簽核送審")) hasExistingApproval = true;

          // 更新子專案名稱
          if (t.name.includes(`[${oldSubProjName}]`)) {
            t.name = t.name.replace(`[${oldSubProjName}]`, `[${newSubName}]`);
          }
          t.parentSubProject = newSubName;

          // 若未鎖定且有選擇人員：變更負責人
          if (!isAssigneeLocked && newAssigneeId) {
            const isChanged = (t.assigneeId !== newAssigneeId);
            if (!t.isCompleted) {
              t.assigneeId = newAssigneeId;
              t.assigneeName = newAssigneeName;
              // 最高主管/管理員直接指派時立即生效 (false)；開案者在審核中/退回修改時，若指派給他人則維持待核准/待接收 (true)
              t.isPendingAcceptance = isDirectBossAssign ? false : (newAssigneeId !== proj.ownerId);
              
              if (isChanged) {
                if (!t.history) t.history = [];
                t.history.push({
                  timestamp: ts,
                  progress: t.progress || 0,
                  type: 'update',
                  daysPassed: 0,
                  delayReason: '',
                  remark: isDirectBossAssign 
                    ? `👑 主管【${myName}】直接指派給【${newAssigneeName}】`
                    : `✏️ 變更指派人員為【${newAssigneeName}】`
                });
              }
            }
          }
        }
      });

      // 卷宗人員切換邏輯
      if (!isAssigneeLocked) {
         if (isNewAssigneeDossier && !hasExistingApproval) {
            let defaultStart = getTodayStr();
            if (firstSubTaskIndex !== -1 && tasks[firstSubTaskIndex]) {
               defaultStart = tasks[firstSubTaskIndex].start;
            }
            
            const approvalTask = {
              name: `[${newSubName}] 簽核送審`,
              start: defaultStart,
              end: defaultStart,
              progress: 0,
              isCompleted: false,
              completedAt: null,
              delayReason: "",
              lastUpdatedAt: ts,
              reportedCompleted: false,
              assigneeId: newAssigneeId,
              assigneeName: newAssigneeName,
              isSubProjectTask: true,
              parentSubProject: newSubName,
              createdAt: Date.now(),
              isPendingAcceptance: isDirectBossAssign ? false : (newAssigneeId !== proj.ownerId),
              history: [{ timestamp: ts, progress: 0, type: 'create', daysPassed: 0, delayReason: '', remark: '系統自動補入簽核關卡' }]
            };
            
            if (firstSubTaskIndex !== -1) {
                tasks.splice(firstSubTaskIndex, 0, approvalTask);
            } else {
                tasks.push(approvalTask);
            }
         } else if (!isNewAssigneeDossier && hasExistingApproval) {
            tasks = tasks.filter(t => !(t.isSubProjectTask && t.parentSubProject === newSubName && t.name.includes("簽核送審")));
         }
      }

      tasks.sort((a, b) => {
        if (a.name && a.name.includes("[系統通知]")) return -1;
        if (b.name && b.name.includes("[系統通知]")) return 1;
        return (a.start || "").localeCompare(b.start || "");
      });

      const updatePayload = { tasks };

      if (!isAssigneeLocked && newAssigneeId) {
        let collabUids = Array.isArray(proj.collaboratorUids) ? [...proj.collaboratorUids] : [];
        
        // 若更換了人員，檢查舊人員是否在此專案已無其他任務，若無則移出白名單
        if (oldAssigneeId && oldAssigneeId !== newAssigneeId && oldAssigneeId !== proj.ownerId) {
          const stillHasOtherTask = tasks.some(t => t.assigneeId === oldAssigneeId && !t.name?.includes("[系統通知]"));
          if (!stillHasOtherTask) {
            collabUids = collabUids.filter(uid => uid !== oldAssigneeId);
          }
        }

        if (!collabUids.includes(newAssigneeId)) collabUids.push(newAssigneeId);
        updatePayload.collaboratorUids = collabUids;

        if (isDirectBossAssign) {
          const history = Array.isArray(proj.approvalHistory) ? [...proj.approvalHistory] : [];
          history.push({
            step: '👑 主管變更子專案指派',
            operatorName: myName,
            operatorUid: auth.currentUser?.uid || "",
            role: roleNames[currentUserData.role] || currentUserData.role,
            time: ts,
            remark: `將子專案【${newSubName}】指派給【${newAssigneeName}】（立即生效）`
          });
          updatePayload.approvalHistory = history;

          if (proj.status === 'pending_approval') {
            updatePayload.status = 'active';
            updatePayload["approvalConfig.approvalStatus"] = 'approved';
            updatePayload["approvalConfig.currentAssigneeUid"] = "";
          }
        } else if ((proj.status === 'pending_approval' || proj.status === 'rejected') && proj.approvalConfig) {
          // 開案者在「審核中」或「已退回」修改指派人員時，同步更新審核說明
          updatePayload["approvalConfig.approvalDesc"] = `子專案【${newSubName}】已變更指派人員為【${newAssigneeName}】。`;
        }
      }

      await updateDoc(doc(db, "projects", projId), updatePayload);

      if (isDirectBossAssign && newAssigneeId && newAssigneeId !== auth.currentUser?.uid) {
        sendNotificationEmail({
          targetUid: newAssigneeId,
          projTitle: proj.title,
          type: '主管指派子專案通知',
          reason: `主管【${myName}】已將專案【${proj.title}】的子專案【${newSubName}】指派給您，專案已直接加入您的未完成清單。`,
          senderName: myName
        });
      }

      closeGeneralEditModal();
      alert(`✅ 子專案【${newSubName}】已更新！${isDirectBossAssign && newAssigneeId ? `已直接指派給【${newAssigneeName}】，專案已立即顯示於該人員清單中。` : ''}`);
      renderProjects();
      if (typeof window.renderNotifications === 'function') window.renderNotifications();
      return;
    }
    
    if (type === 'project') {
      const title = document.getElementById("edit-val-proj-title").value.trim();
      const checkboxes = document.querySelectorAll('input[name="edit_collab"]:checked');
      const collaborators = Array.from(checkboxes).map(cb => cb.value);

      if (!title) return alert("專案名稱不可為空！");

      const proj = allProjectsData.find(p => p.id === id);
      const updateData = { title, collaborators };

      // 🌟【修復核心】清理被取消部門的成員白名單
      if (proj && Array.isArray(proj.collaboratorUids)) {
        let cleanUids = proj.collaboratorUids.filter(uid => {
          // 開案者本人保留
          if (uid === proj.ownerId) return true;
          
          // 檢查該人員所屬部門是否仍在「開放瀏覽」清單中
          const u = allUsersList.find(x => x.uid === uid);
          const uDept = u ? (u.dept || "設計部") : "";
          const isDeptStillAllowed = collaborators.includes(uDept);

          // 檢查該人員名下是否「已有被指派的實質任務」
          const hasAssignedTask = (proj.tasks || []).some(t => 
            t.assigneeId === uid && 
            !t.name?.includes("[系統通知]")
          );

          // 只要部門仍在開放清單，或該人員有接任務，就保留；否則直接踢出瀏覽名單
          return isDeptStillAllowed || hasAssignedTask;
        });
        updateData.collaboratorUids = cleanUids;
      }

      // 🌟 檢查更換專案負責人
      const ownerSelect = document.getElementById("edit-val-proj-owner");
      if (ownerSelect) {
        const newOwnerUid = ownerSelect.value;
        const newOwnerUser = allUsersList.find(u => u.uid === newOwnerUid);
        const proj = allProjectsData.find(p => p.id === id);

        // 若開案負責人有變動 (例如 A 轉交給 B)
        if (newOwnerUser && proj && proj.ownerId !== newOwnerUid) {
          const oldOwnerUid = proj.ownerId;
          updateData.ownerId = newOwnerUid;
          updateData.ownerName = newOwnerUser.name;

          if (Array.isArray(proj.tasks)) {
            updateData.tasks = proj.tasks.map(t => {
              const isTaskDone = (t.isCompleted === true || t.progress >= 100);
              const isOldOwnerTask = (t.assigneeId === oldOwnerUid || !t.assigneeId);

              // 🌟 1. 已 100% 完成的工作：維持原負責人，保留歷史執行紀錄
              if (isTaskDone) {
                return t;
              }

              // 🌟 2. 屬於原開案者 (A) 且「尚未完成」的工作：直接切換至新負責人 (B)
              if (isOldOwnerTask) {
                return {
                  ...t,
                  assigneeId: newOwnerUid,
                  assigneeName: newOwnerUser.name
                };
              }

              // 🌟 3. 若協作者為其他同仁：完整保留，不變動其指派
              return t;
            });
          }

          // 確保新負責人 (B) 納入專案成員清單
          let collabUids = Array.isArray(proj.collaboratorUids) ? [...proj.collaboratorUids] : [];
          if (!collabUids.includes(newOwnerUid)) collabUids.push(newOwnerUid);
          updateData.collaboratorUids = collabUids;
        }
      }

      await updateDoc(doc(db, "projects", id), updateData);
      closeGeneralEditModal();
      alert("✅ 專案負責人已變更！未完成細項已移交，已完成與其他同仁之項目皆已保留。");
      renderProjects();
      return;
    } else if (type === 'task') {
      const proj = allProjectsData.find(p => p.id === id); 
      const tasks = [...proj.tasks];
      
      tasks[extra].name = document.getElementById("edit-val-name").value.trim();
      tasks[extra].start = document.getElementById("edit-val-start").value;
      tasks[extra].end = document.getElementById("edit-val-end").value;
      
      if (tasks[extra].isSubProjectTask && !tasks[extra].name.includes("簽核流程")) {
          if (!tasks[extra].datesSetAt) tasks[extra].datesSetAt = Date.now();
      }

      // 🌟 核心修復：修改日期後，自動依起始時間 (start) 重新排序
      tasks.sort((a, b) => {
        if (a.name && a.name.includes("[系統通知]")) return -1;
        if (b.name && b.name.includes("[系統通知]")) return 1;
        return (a.start || "").localeCompare(b.start || "");
      });
      
      await updateDoc(doc(db, "projects", id), { tasks });
      
    } else if (type === 'adhoc') {
      // 🌟 從 Quill 編輯器抓取 HTML 內容，取代原本讀取純文字 input 的方式
      let newReason = window.editAdhocQuill ? window.editAdhocQuill.root.innerHTML.trim() : "";
      if (newReason === '<p><br></p>') newReason = "";

      await updateDoc(doc(db, "ad_hoc_events", id), {
        title: document.getElementById("edit-val-title").value.trim(),
        startDate: document.getElementById("edit-val-start").value,
        reason: newReason
      });
      
    } else if (type === 'weekly') {
      const weekly = allWeeklyData.find(w => w.id === id);
      const updateData = {};
      if (weekly.items && weekly.items.length > 0) {
        const newItems = [];
        for (let idx = 0; idx < weekly.items.length; idx++) {
          const pSel = document.getElementById(`edit-weekly-proj-${idx}`);
          const tSel = document.getElementById(`edit-weekly-task-${idx}`);
          const content = document.getElementById(`edit-val-item-${idx}`).value.trim();

          const pId = pSel ? pSel.value : weekly.items[idx].projectId;
          const pName = pSel && pSel.selectedIndex >= 0 ? pSel.options[pSel.selectedIndex].text : weekly.items[idx].projectName;
          
          const tId = (pId === 'SPECIAL_ADHOC' || pId === 'SPECIAL_OTHER') ? (tSel ? tSel.value : "") : (tSel ? tSel.value : weekly.items[idx].taskId);
          const tName = (pId === 'SPECIAL_ADHOC' || pId === 'SPECIAL_OTHER') ? (tSel && tSel.selectedIndex >= 0 ? tSel.options[tSel.selectedIndex].text : "") : (tSel && tSel.selectedIndex >= 0 ? tSel.options[tSel.selectedIndex].text : weekly.items[idx].taskName);

          newItems.push({
            projectId: pId,
            projectName: pName,
            taskId: tId,
            taskName: tName,
            content: content
          });
        }
        updateData.items = newItems;
      }
      await updateDoc(doc(db, "weekly_reports", id), updateData);
      
    } else if (type === 'template') {
      const newName = document.getElementById("edit-tpl-name").value.trim();
      const container = document.getElementById("edit-tpl-tasks-container");
      const tasks = [];
      
      for (let r of container.children) {
          if (r.classList.contains('tpl-task-row')) {
              const name = r.querySelector('.task-name').value.trim();
              const start = r.querySelector('.task-start').value;
              const days = parseInt(r.querySelector('.task-days').value) || 1;
              const end = r.querySelector('.task-end').value;
              if (name) tasks.push({ type: 'task', name, start, days, end });
          } else if (r.classList.contains('tpl-subproject-row')) {
              const subProjName = r.querySelector('.subproject-name').value.trim() || "未命名子專案";
              const assigneeId = r.querySelector('.subproject-assignee').value;
              
              const subTasks = [];
              r.querySelectorAll('.sub-task-item').forEach(st => {
                  const sName = st.querySelector('.sub-task-name').value.trim();
                  const sStart = st.querySelector('.sub-task-start').value;
                  const sDays = parseInt(st.querySelector('.sub-task-days').value) || 1;
                  const sEnd = st.querySelector('.sub-task-end').value;
                  const isApproval = st.classList.contains('is-approval-task');
                  if (sName) subTasks.push({ name: sName, start: sStart, days: sDays, end: sEnd, isApproval });
              });
              tasks.push({ type: 'subproject', name: subProjName, assigneeId, subTasks });
          }
      }
      
      projectTemplates[id].name = newName || `模板${id+1}`;
      projectTemplates[id].tasks = tasks;
      await setDoc(doc(db, "user_templates", auth.currentUser.uid), { templates: projectTemplates }, { merge: true });
    }
    
    closeGeneralEditModal(); 
    alert("✅ 資料修改成功！");
  } catch (err) { 
    alert("修改失敗：" + err.message); 
  }
};

window.toggleUserEditPermission = async (uid, checked) => {
  if (currentUserData.role !== 'admin') return alert('權限不足！');
  try { 
    await updateDoc(doc(db, "users", uid), { canEdit: checked }); 
  } catch(err) { 
    alert('設定失敗：'+err.message); 
  }
};

  // 🌟 儲存人員是否為「卷宗」人員
window.toggleUserDossier = async (uid, checked) => {
  if (currentUserData.role !== 'admin') return alert('權限不足！');
  try { 
    await updateDoc(doc(db, "users", uid), { isDossier: checked }); 
  } catch(err) { 
    alert('設定失敗：'+err.message); 
  }
};

window.resetUserPassword = (email) => {
  if (confirm(`確定要發送「重設密碼」信件至 ${email} 嗎？\n系統將寄送一封專屬連結信件，員工點擊後即可自行重設密碼。`)) {
    sendPasswordResetEmail(auth, email).then(() => alert(`✅ 重設密碼信件已成功發送至：${email}\n請員工前往信箱收信。`)).catch(err => alert("發送失敗: " + err.message));
  }
};

window.rescueUserProjects = async (uid, userName) => {
  if (!userName) return alert("請先為該人員設定姓名！");
  if (!confirm(`【資料救援】\n即將掃描系統中所有署名為「${userName}」的舊專案與事件，強制綁回給這個帳號。\n確定要進行修復嗎？`)) return;
  try {
    let pCount = 0, wCount = 0;
    for (let p of allProjectsData) { 
      if (p.ownerName === userName && p.ownerId !== uid) { 
        await updateDoc(doc(db, "projects", p.id), { ownerId: uid }); 
        pCount++; 
      } 
    }
    for (let w of allWeeklyData) { 
      if (w.ownerName === userName && w.ownerId !== uid) { 
        await updateDoc(doc(db, "weekly_reports", w.id), { ownerId: uid }); 
        wCount++; 
      } 
    }
    for (let a of allAdHocData) { 
      if (a.ownerName === userName && a.ownerId !== uid) { 
        await updateDoc(doc(db, "ad_hoc_events", a.id), { ownerId: uid }); 
      } 
    }
    alert(`🎉 救援成功！\n已為「${userName}」找回：\n- ${pCount} 個專案\n- ${wCount} 份週報\n請重新點擊左側人員檢視查看。`);
  } catch (err) { 
    alert("救援失敗：" + err.message); 
  }
};

function loadOrgUsers() {
  const rolePriority = { admin: 1, top_manager: 2, senior_manager: 3, manager: 4, assistant_manager: 5, staff: 6 };

  onSnapshot(collection(db, "users"), (snapshot) => {
    const tbody = document.getElementById("user-list-tbody"); 
    const supervisorSelect = document.getElementById("new-user-supervisor");
    tbody.innerHTML = ""; 
    supervisorSelect.innerHTML = '<option value="">-- 無 --</option>'; 
    
    allUsersList = [];
    
    // 🌟 動態插入「卷宗」表頭 (加入安全容錯，防止登入渲染卡死)
    try {
        const tbodyElem = document.getElementById("user-list-tbody");
        if (tbodyElem) {
            const table = tbodyElem.closest("table");
            if (table) {
                const theadTr = table.querySelector("thead tr");
                if (theadTr && !theadTr.querySelector(".dossier-th")) {
                    const ths = theadTr.querySelectorAll("th");
                    if (ths.length > 0) {
                        const dossierTh = document.createElement("th");
                        dossierTh.className = "dossier-th";
                        dossierTh.style.width = "6%";
                        dossierTh.style.textAlign = "center";
                        dossierTh.innerText = "卷宗";
                        // 確保安全插入
                        if (ths[0].nextSibling) {
                            theadTr.insertBefore(dossierTh, ths[0].nextSibling);
                        } else {
                            theadTr.appendChild(dossierTh);
                        }
                    }
                }
            }
        }
    } catch (e) {
        console.warn("表頭動態新增略過 (UI 尚未就緒):", e);
    }
    snapshot.forEach(docSnap => {
      const u = docSnap.data(); 
      // 🌟 自動補齊：如果沒有 email，但有帳號且格式包含 @，自動補齊並同步至資料庫
      if (!u.email && u.account && u.account.includes('@')) {
        u.email = u.account;
        updateDoc(doc(db, "users", docSnap.id), { email: u.account }).catch(console.warn);
      }
      
      allUsersList.push({ uid: docSnap.id, ...u });
      if (["top_manager", "senior_manager", "manager", "assistant_manager"].includes(u.role)) {
        supervisorSelect.innerHTML += `<option value="${docSnap.id}">${u.name} (${roleNames[u.role] || u.role})</option>`;
      }
    });

    allUsersList.sort((a, b) => {
      const deptA = a.dept || "設計部";
      const deptB = b.dept || "設計部";
      const deptIdxA = departmentList.indexOf(deptA);
      const deptIdxB = departmentList.indexOf(deptB);

      if (deptIdxA !== deptIdxB) {
        return (deptIdxA === -1 ? 99 : deptIdxA) - (deptIdxB === -1 ? 99 : deptIdxB);
      }
      return (rolePriority[a.role] || 99) - (rolePriority[b.role] || 99);
    });

    let currentDeptGroup = "";

    allUsersList.forEach(u => {
      const uDept = u.dept || "設計部";
      
      if (uDept !== currentDeptGroup) {
        currentDeptGroup = uDept;
        const deptTr = document.createElement("tr");
        deptTr.innerHTML = `<td colspan="8" style="background: #f1f5f9; font-weight: 700; color: #334155; padding: 10px 16px;">🏢 ${currentDeptGroup}</td>`;
        tbody.appendChild(deptTr);
      }

      const supUser = allUsersList.find(x => x.uid === u.supervisorId); 
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td style="text-align: center;">
          <label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer;">
            <input type="checkbox" onchange="toggleUserEditPermission('${u.uid}', this.checked)" ${u.canEdit ? 'checked' : ''} ${currentUserData.role === 'admin' ? '' : 'disabled'}>
            <span>開放</span>
          </label>
        </td>
        <!-- 🌟 新增卷宗勾選框 -->
        <td style="text-align: center;">
          <input type="checkbox" onchange="toggleUserDossier('${u.uid}', this.checked)" ${u.isDossier ? 'checked' : ''} ${currentUserData.role === 'admin' ? '' : 'disabled'} title="設定為卷宗人員 (自動加入簽核送審)" style="cursor:pointer; transform:scale(1.2);">
        </td>
        <td><strong>${u.name || '未命名'}</strong></td>
        <td>${u.email || '-'}</td>
        <td><span class="pill" style="background:#f1f5f9; color:#334155;">${u.dept || '設計部'}</span></td>
        <td><span class="pill pill-role">${roleNames[u.role] || u.role}</span></td>
        <td>${supUser ? `${supUser.name}` : "-"}</td>
        <td>
          <button class="action-btn" onclick="openEditModal('${u.uid}')" style="margin-right:4px;">編輯</button>
          <button class="action-btn" onclick="resetUserPassword('${u.email}')" style="margin-right:4px;">重設密碼</button>
          <button class="action-btn" onclick="rescueUserProjects('${u.uid}', '${u.name}')" style="margin-right:4px; border-color:#f59e0b; color:#f59e0b;" title="找回建立錯ID的資料">找回資料</button>
          ${u.uid !== auth.currentUser.uid ? `<button class="action-btn danger" onclick="deleteUserDoc('${u.uid}', '${u.name}')">刪除</button>` : ''}
        `;
      tbody.appendChild(tr);
    });
    renderOrgChart();

    // 🌟 改用防抖排程器，避免組織成員載入時與專案監聽競爭卡死
    if (typeof window.triggerProjectsUpdate === 'function') {
      window.triggerProjectsUpdate();
    } else {
      renderProjects();
    }
  });
}

document.getElementById("btn-create-user").addEventListener("click", async () => {
  const name = document.getElementById("new-user-name").value.trim(); 
  const email = document.getElementById("new-user-email").value.trim(); 
  const pass = document.getElementById("new-user-pass").value.trim();
  const dept = document.getElementById("new-user-dept").value;
  const role = document.getElementById("new-user-role").value;
  const supervisorId = document.getElementById("new-user-supervisor").value || null;

  if (!name || !email || pass.length < 6) return alert("資料填寫不全或密碼太短！");
  try {
    const secApp = initializeApp(firebaseConfig, "Secondary"); 
    const secAuth = getAuth(secApp);
    const userCred = await createUserWithEmailAndPassword(secAuth, email, pass); 
    await signOut(secAuth);

    // 👇 就是放在這裡（取代原本的 setDoc）
    await setDoc(doc(db, "users", userCred.user.uid), { 
      name, 
      account: email, // 登入帳號
      email: email,   // 系統自動將帳號同步為 email
      dept, 
      role, 
      supervisorId, 
      canEdit: false, 
      createdAt: serverTimestamp() 
    });

    alert(`人員 ${name} 建立成功！`);
  } catch (err) { 
    alert("建立失敗: " + err.message); 
  }
});

window.injectDeptManageUI = () => {
  // 1. 防重複檢查：如果畫面上已經有這個工具列，就不再重複建立
  if (document.getElementById("dept-manage-bar")) return;

  // 2. 鎖定錨點容器：找到「組織架構管理」的表格容器或外層面板
  const orgPanel = document.getElementById("org-table-view-container") || document.getElementById("tab-org");
  if (!orgPanel) return;

  // 3. 建立工具列外層 div，並設定彈性排列 (Flexbox) 與美化樣式
  const bar = document.createElement("div");
  bar.id = "dept-manage-bar";
  bar.style.cssText = `
    display: flex; 
    gap: 8px; 
    align-items: center; 
    background: #f8fafc; 
    padding: 12px 16px; 
    border-radius: 8px; 
    border: 1px solid #e2e8f0; 
    margin-bottom: 16px;
  `;

  // 4. 塞入標籤、文字輸入框與綁定點擊事件的按鈕
  bar.innerHTML = `
    <span style="font-weight: bold; color: #1e293b; font-size: 14px;">🏢 部門設定：</span>
    <input type="text" id="new-dept-name-input" class="input-control" placeholder="輸入新部門名稱..." style="width: 200px; height: 32px; font-size: 13px;">
    <button type="button" class="btn-primary" style="width: auto; padding: 4px 14px; font-size: 13px;" onclick="addNewDepartment()">➕ 新增部門</button>
  `;

  // 5. 插入 DOM：將此控制列放置在 orgPanel 的「正前方 (上方)」
  orgPanel.parentNode.insertBefore(bar, orgPanel);
};

window.openEditModal = (uid) => {
  const u = allUsersList.find(x => x.uid === uid);
  document.getElementById("edit-user-uid").value = u.uid; 
  document.getElementById("edit-user-name").value = u.name || ''; 
  document.getElementById("edit-user-dept").value = u.dept || '設計部';
  document.getElementById("edit-user-role").value = u.role || 'staff';
  
  const supSelect = document.getElementById("edit-user-supervisor"); 
  supSelect.innerHTML = '<option value="">-- 無 --</option>';
  allUsersList.forEach(user => { 
    if (user.uid !== uid && ["top_manager", "senior_manager", "manager", "assistant_manager"].includes(user.role)) {
      supSelect.innerHTML += `<option value="${user.uid}">${user.name} (${roleNames[user.role] || user.role})</option>`;
    }
  });
  supSelect.value = u.supervisorId || ''; 
  document.getElementById("edit-user-modal").classList.add("active");
};

window.closeEditModal = () => document.getElementById("edit-user-modal").classList.remove("active");

window.submitEditUser = async () => {
  try {
    const uidToEdit = document.getElementById("edit-user-uid").value;
    const newName = document.getElementById("edit-user-name").value.trim();
    
    await updateDoc(doc(db, "users", uidToEdit), { 
      name: newName, 
      dept: document.getElementById("edit-user-dept").value,
      role: document.getElementById("edit-user-role").value, 
      supervisorId: document.getElementById("edit-user-supervisor").value || null 
    });
    
    closeEditModal(); 
    alert("人員資訊更新成功！");

    if (uidToEdit === auth.currentUser.uid) {
      currentUserData.name = newName;
      document.getElementById("user-display-name").innerText = newName;
      document.getElementById("user-avatar").innerText = newName.charAt(0).toUpperCase();
    }
  } catch (err) { 
    alert("更新失敗: " + err.message); 
  }
};

window.deleteUserDoc = async (uid, name) => { 
  if (currentUserData.role !== 'admin') return alert("權限不足！");
  if (confirm(`確定刪除 ${name} 嗎？`)) { 
    try { 
      await deleteDoc(doc(db, "users", uid)); 
      alert(`已移除 ${name}！`); 
    } catch (err) { 
      alert("刪除失敗: " + err.message); 
    } 
  } 
};

document.getElementById("btn-update-password").addEventListener("click", async () => {
  const newPass = document.getElementById("profile-new-pass").value;
  const confirmPass = document.getElementById("profile-confirm-pass").value;

  if (!newPass || newPass.length < 6) return alert("新密碼至少需要 6 個字元！");
  if (newPass !== confirmPass) return alert("兩次輸入的密碼不一致！");

  if (!confirm("確定要更改您的登入密碼嗎？")) return;

  try {
    await updatePassword(auth.currentUser, newPass);
    alert("✅ 密碼更換成功！下次登入請使用新密碼。");
    document.getElementById("profile-new-pass").value = "";
    document.getElementById("profile-confirm-pass").value = "";
  } catch (error) {
    if (error.code === 'auth/requires-recent-login') {
      alert("⚠️ 基於安全考量，更換密碼需要您『最近剛登入過』。\n請先點擊右上角登出，重新使用舊密碼登入後，再嘗試修改密碼！");
    } else {
      alert("密碼更換失敗：" + error.message);
    }
  }
});

function getNowTimeStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

window.openPauseModal = (projId) => {
  document.getElementById("pause-proj-id").value = projId;
  document.getElementById("pause-reason-input").value = "";
  const todayStr = getTodayStr();
  const dateInput = document.getElementById("pause-start-date");
  dateInput.value = todayStr;
  dateInput.min = todayStr;
  document.getElementById("pause-request-modal").classList.add("active");
};

window.closePauseModal = () => document.getElementById("pause-request-modal").classList.remove("active");

window.submitPauseRequest = async () => {
  const projId = document.getElementById("pause-proj-id").value;
  const reason = document.getElementById("pause-reason-input").value.trim();
  const startDate = document.getElementById("pause-start-date").value; 
  
  if (!startDate) return alert("請選擇暫停起始日期！");
  if (!reason) return alert("請務必填寫暫停原因！");

  const proj = allProjectsData.find(p => p.id === projId);
  const myName = currentUserData.name || auth.currentUser?.email?.split('@')[0] || "人員";

  try {
    await updateDoc(doc(db, "projects", projId), {
      status: "pause_requested",
      pauseReason: reason,
      pauseStartDate: startDate, 
      pauseRequestedBy: myName,
      pauseRequestedAt: getNowTimeStr(),
      lastPauseRequestedUid: auth.currentUser.uid
    });
    
    // 🌟 發送 Mail 通知所有最高級主管 (top_manager) 與管理員 (admin)
    sendNotificationEmail({
      targetRole: 'top_manager',
      projTitle: proj?.title || '未命名專案',
      type: '專案暫停申請審核通知',
      reason: `申請同仁：${myName}\n暫停起始日：${startDate}\n暫停原因：${reason}`,
      senderName: myName
    });

    window.closePauseModal(); 
    alert("已送出暫停申請，並已寄發信件通知最高級主管與管理員審核！");
  } catch (err) {
    alert("送出失敗：" + err.message);
  }
};

window.approvePause = async (projId) => {
    if (!confirm("確定要執行此同意審核嗎？")) return;
    const proj = allProjectsData.find(p => p.id === projId);
    if (!proj) return;
    
    const history = proj.pauseHistory || [];
    const logs = proj.auditLogs || []; 
    const tasks = [...proj.tasks];
    const ts = getNowTimeStr();
    const managerName = currentUserData.name || "主管";

    if (proj.status === 'pause_requested') {
        const startDateToUse = proj.pauseStartDate || getTodayStr();
        const reqBy = proj.pauseRequestedBy || "未記錄";
        const reqAt = proj.pauseRequestedAt || "未記錄";
        const reason = proj.pauseReason || "未記錄";
        const reqByUid = proj.lastPauseRequestedUid || proj.ownerId;

        history.push({ start: startDateToUse, end: null, reason: reason, requestedAt: reqAt });
        
        logs.push({ 
            action: '✅ 同意暫停', 
            manager: managerName, 
            time: ts,
            reqBy: reqBy, reqAt: reqAt, reqStart: startDateToUse, reqReason: reason
        });

        tasks.push({
            name: `[系統通知] 您的專案 [${proj.title}] 暫停申請已被【${managerName}】✅ 同意 (原因: ${reason || '無'})`,
            start: getTodayStr(),
            end: getTodayStr(),
            progress: 100,
            isCompleted: true,
            isSubProjectTask: true,
            parentSubProject: "專案審核通知",
            assigneeId: reqByUid,
            assigneeName: reqBy,
            isPendingAcceptance: false,
            isSystemNotifUnread: true,
            assignedByUid: auth.currentUser.uid,
            assignedByName: managerName,
            assignedAt: ts,
            history: [{ timestamp: ts, progress: 100, type: 'create', daysPassed: 0, delayReason: '', remark: `✅ 主管已同意專案暫停 (原因: ${reason || '無'})` }]
        });

        await updateDoc(doc(db, "projects", projId), {
            status: "paused",
            pauseHistory: history,
            auditLogs: logs,
            tasks: tasks,
            pauseStartDate: "", 
            pauseRequestedAt: "", 
            pauseRequestedBy: "", 
            pauseReason: ""
            // 🌟 保留 lastPauseRequestedUid，千萬不要刪除！
        });

        // 🌟 補上：寄信通知申請人（主管已同意暫停）
        sendNotificationEmail({
          targetUid: reqByUid,
          projTitle: proj.title,
          type: '專案暫停申請審核核准通知',
          reason: `主管【${managerName}】已同意您的專案暫停申請！(暫停原因: ${reason || '無'})`,
          senderName: managerName
        });
      
        alert("已同意暫停申請，並已發送系統通知給申請人！");
    } 
    else if (proj.status === 'resume_requested') {
        const lastPause = history[history.length - 1];
        const resumeDate = proj.resumeRequestedDate || getTodayStr();
        const reqBy = proj.resumeRequestedBy || "未記錄";
        const targetResumeUid = proj.lastResumeRequestedUid || proj.ownerId;

        if (lastPause && !lastPause.end) {
            lastPause.end = resumeDate;
            let shiftDays = getWorkingDays(lastPause.start, resumeDate);
            let actualShift = Math.max(0, shiftDays - 1); 
            lastPause.days = actualShift;

            logs.push({ 
                action: `▶️ 同意恢復執行 (遞延 ${actualShift} 天)`, 
                manager: managerName, 
                time: ts,
                reqBy: reqBy, reqAt: proj.resumeRequestedAt || '-', reqStart: resumeDate, reqReason: '專案申請恢復執行'
            });

            const updatedTasks = proj.tasks.map(t => {
              if (t.isCompleted) return t;
              if (t.start >= lastPause.start) return { ...t, start: calculateEndDateByDays(t.start, actualShift + 1), end: calculateEndDateByDays(t.end, actualShift + 1) };
              if (t.end >= lastPause.start) return { ...t, end: calculateEndDateByDays(t.end, actualShift + 1) };
              return t;
            });

            updatedTasks.push({
                name: `[系統通知] 您的專案 [${proj.title}] 恢復執行申請已被【${managerName}】✅ 同意`,
                start: getTodayStr(),
                end: getTodayStr(),
                progress: 100,
                isCompleted: true,
                isSubProjectTask: true,
                parentSubProject: "專案審核通知",
                assigneeId: targetResumeUid,
                assigneeName: reqBy,
                isPendingAcceptance: false,
                isSystemNotifUnread: true,
                assignedByUid: auth.currentUser.uid,
                assignedByName: managerName,
                assignedAt: ts,
                history: [{ timestamp: ts, progress: 100, type: 'create', daysPassed: 0, delayReason: '', remark: '主管已同意恢復' }]
            });

            await updateDoc(doc(db, "projects", projId), {
                status: 'active',
                pauseHistory: history,
                auditLogs: logs,
                tasks: updatedTasks,
                resumeRequestedDate: "", 
                resumeRequestedBy: "", 
                resumeRequestedAt: ""
                // 🌟 保留 lastResumeRequestedUid，千萬不要刪除！
            });

            // 🌟 補上：寄信通知申請人（主管已同意恢復執行）
            sendNotificationEmail({
              targetUid: targetResumeUid,
              projTitle: proj.title,
              type: '專案恢復執行審核核准通知',
              reason: `主管【${managerName}】已同意您的專案恢復執行申請！時程已自動向後遞延 ${actualShift} 天。`,
              senderName: managerName
            });
          
            alert("已同意恢復執行，並已發送系統通知給申請人！");
        }
    }
};

window.rejectPause = async (projId) => {
    const reason = prompt("請輸入退回原因：", "");
    if (reason === null) return; 

    const proj = allProjectsData.find(p => p.id === projId);
    if (!proj) return;
    
    const logs = proj.auditLogs || [];
    const tasks = [...proj.tasks];
    const ts = getNowTimeStr();
    const managerName = currentUserData.name || "主管";
  
    if (proj.status === 'pause_requested') {
        const reqBy = proj.pauseRequestedBy || "未記錄";
        // 🌟 確保優先抓取申請人 UID
        const targetApplicantUid = proj.lastPauseRequestedUid || proj.ownerId;

        logs.push({ action: '❌ 退回暫停申請', manager: managerName, time: ts, reqBy: reqBy, reqAt: proj.pauseRequestedAt, reqStart: proj.pauseStartDate, reqReason: proj.pauseReason });

        tasks.push({
            name: `[系統通知] 您的專案 [${proj.title}] 暫停申請已被退回 (原因: ${reason || '無'})`,
            start: getTodayStr(),
            end: getTodayStr(),
            progress: 100,
            isCompleted: true,
            isSubProjectTask: true,
            parentSubProject: "專案審核通知",
            assigneeId: targetApplicantUid,
            assigneeName: reqBy,
            isPendingAcceptance: false, // 設為 false，直接顯示已通知
            isSystemNotifUnread: true,   // 🌟 標記為未讀，方便紅點提示
            assignedByUid: auth.currentUser.uid,
            assignedByName: managerName,
            assignedAt: ts,
            history: [{ timestamp: ts, progress: 100, type: 'create', daysPassed: 0, delayReason: '', remark: `暫停申請被退回: ${reason || '無'}` }]
        });

        await updateDoc(doc(db, "projects", projId), {
            status: "active", pauseReason: "", pauseRequestedBy: "", pauseStartDate: "", pauseRequestedAt: "", auditLogs: logs, tasks: tasks
        });

        // 🌟 補上：寄信通知申請人（暫停申請被退回）
        sendNotificationEmail({
          targetUid: targetApplicantUid,
          projTitle: proj.title,
          type: '專案暫停申請退回通知',
          reason: `主管【${managerName}】退回了您的專案暫停申請。退回原因：${reason || '無'}`,
          senderName: managerName
        });
      
        alert("已退回暫停申請，並已發送系統通知給申請人！");
        
    } else if (proj.status === 'resume_requested') {
        const reqBy = proj.resumeRequestedBy || "未記錄";
        // 🌟 確保優先抓取申請人 UID
        const targetApplicantUid = proj.lastResumeRequestedUid || proj.ownerId;

        logs.push({ action: '❌ 退回恢復申請', manager: managerName, time: ts, reqBy: reqBy, reqAt: proj.resumeRequestedAt, reqStart: proj.resumeRequestedDate, reqReason: '恢復執行申請' });

        tasks.push({
            name: `[系統通知] 您的專案 [${proj.title}] 恢復執行申請已被退回 (原因: ${reason || '無'})`,
            start: getTodayStr(),
            end: getTodayStr(),
            progress: 100,
            isCompleted: true,
            isSubProjectTask: true,
            parentSubProject: "專案審核通知",
            assigneeId: targetApplicantUid,
            assigneeName: reqBy,
            isPendingAcceptance: false,
            isSystemNotifUnread: true,
            assignedByUid: auth.currentUser.uid,
            assignedByName: managerName,
            assignedAt: ts,
            history: [{ timestamp: ts, progress: 100, type: 'create', daysPassed: 0, delayReason: '', remark: `恢復申請被退回: ${reason || '無'}` }]
        });

        await updateDoc(doc(db, "projects", projId), {
            status: "paused", resumeRequestedDate: "", resumeRequestedBy: "", resumeRequestedAt: "", auditLogs: logs, tasks: tasks
        });

        // 🌟 補上：寄信通知申請人（恢復申請被退回）
        sendNotificationEmail({
          targetUid: targetApplicantUid,
          projTitle: proj.title,
          type: '專案恢復申請退回通知',
          reason: `主管【${managerName}】退回了您的專案恢復申請。退回原因：${reason || '無'}`,
          senderName: managerName
        });
      
        alert("已退回恢復執行申請，並已發送系統通知給申請人！");
    }
};
window.resumeProject = async (projId) => {
  if (!confirm("確定要恢復執行此專案嗎？\n系統將會自動結算暫停天數，並將尚未完成的任務時程往後遞延！")) return;
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const todayStr = getTodayStr();
  const history = proj.pauseHistory || [];
  const logs = proj.auditLogs || [];
  const lastPause = history[history.length - 1];

  if (lastPause && !lastPause.end) {
    lastPause.end = todayStr;
    let shiftDays = getWorkingDays(lastPause.start, todayStr);
    let actualShift = Math.max(0, shiftDays - 1); 
    lastPause.days = actualShift;

    logs.push({ 
        action: `▶️ 恢復執行 (遞延 ${actualShift} 天)`, 
        manager: currentUserData.name, 
        time: getNowTimeStr(),
        reqBy: '-', reqAt: '-', reqStart: '-', reqReason: '專案重新啟動'
    });

    const updatedTasks = proj.tasks.map(t => {
      if (t.isCompleted) return t;
      if (t.start >= lastPause.start) return { ...t, start: calculateEndDateByDays(t.start, actualShift + 1), end: calculateEndDateByDays(t.end, actualShift + 1) };
      if (t.end >= lastPause.start) return { ...t, end: calculateEndDateByDays(t.end, actualShift + 1) };
      return t;
    });

    await updateDoc(doc(db, "projects", projId), {
      status: 'active',
      pauseHistory: history,
      auditLogs: logs,
      tasks: updatedTasks
    });
  }
};

window.renderApprovals = () => {
  const tbody = document.getElementById("sub-approvals-list-tbody") || document.getElementById("approvals-list-tbody");
  const emptyState = document.getElementById("sub-approvals-empty-state") || document.getElementById("approvals-empty-state");
  const tableContainer = document.getElementById("sub-approvals-table-container");
  const historyTbody = document.getElementById("sub-approval-history-tbody") || document.getElementById("approval-history-tbody");
  
  if (!tbody) return;
  tbody.innerHTML = "";

  const isTopOrAdmin = (currentUserData.role === 'admin' || currentUserData.role === 'top_manager' || currentUserData.role === 'senior_manager');
  const isDeptManager = (currentUserData.role === 'manager' || currentUserData.role === 'assistant_manager');
  let approvalPendingCount = 0;

  const myUid = auth.currentUser?.uid;
  const btnApprovals = document.getElementById("btn-approvals");

  if (isTopOrAdmin || isDeptManager) {
      if (btnApprovals) btnApprovals.style.display = 'inline-flex';
      
      const pendingApprovals = allProjectsData.filter(p => {
        if (p.status === 'pause_requested' || p.status === 'resume_requested') return isTopOrAdmin;
        if (p.status === 'pending_approval') {
          const cfg = p.approvalConfig || {};
          if (cfg.currentAssigneeUid) return cfg.currentAssigneeUid === myUid;
          if (isTopOrAdmin && (!cfg.currentStage || cfg.currentStage === 'top_manager')) return true;
        }
        return false;
      });
      approvalPendingCount = pendingApprovals.length;
  } else {
      if (btnApprovals) btnApprovals.style.display = 'none';
  }

  const pendingProjects = allProjectsData.filter(p => {
    if (p.status === 'pause_requested' || p.status === 'resume_requested') return isTopOrAdmin;
    if (p.status === 'pending_approval') {
      const cfg = p.approvalConfig || {};
      if (isTopOrAdmin) return true;
      if (isDeptManager && cfg.currentAssigneeUid === auth.currentUser.uid) return true;
    }
    return false;
  });

  if (pendingProjects.length === 0) {
    if (emptyState) emptyState.style.display = "block";
    if (tableContainer) tableContainer.style.display = "none";
  } else {
    if (emptyState) emptyState.style.display = "none";
    if (tableContainer) tableContainer.style.display = "block";
    
    pendingProjects.forEach(p => {
      const isPauseResume = (p.status === 'pause_requested' || p.status === 'resume_requested');
      const isPendingApproval = (p.status === 'pending_approval');
      const isRejected = (p.status === 'rejected' || p.approvalConfig?.approvalStatus === 'rejected');
      const cfg = p.approvalConfig || {};

      let noticeMsg = '';
      let reqBy = p.ownerName || '未知';
      let reqAt = '-';
      let typeLabel = '';
      let reqReason = '';
      let actionButtons = '';

      if (isRejected && p.ownerId === myUid) {
        noticeMsg = `<span style="color:var(--danger); font-weight:bold;">❌ 專案已被退回，請修改後重新送審</span>`;
        typeLabel = '<span class="pill pill-danger">專案被退回</span>';
        reqBy = p.approvalHistory?.slice(-1)[0]?.operatorName || '主管';
        reqReason = p.approvalConfig?.rejectReason || p.approvalHistory?.slice(-1)[0]?.remark || '無備註原因';
        reqAt = p.approvalHistory?.slice(-1)[0]?.time || '-';
        actionButtons = `<button class="action-btn" style="background:#4f46e5; color:#fff; border:none; padding:4px 10px; font-size:12px; width:auto;" onclick="openResubmitModal('${p.id}')">🔄 重新送審</button>`;
      } 
      else if (isPauseResume) {
        let isResume = (p.status === 'resume_requested');
        noticeMsg = isResume ? '⏳ 專案恢復執行審核' : '⏸️ 專案暫停申請審核';
        typeLabel = isResume ? '<span class="pill" style="background:#dcfce7; color:#166534;">專案恢復申請</span>' : '<span class="pill" style="background:#fee2e2; color:#991b1b;">專案暫停申請</span>';
        reqReason = isResume ? '預計恢復執行' : (p.pauseReason || '');
        reqBy = isResume ? p.resumeRequestedBy : p.pauseRequestedBy;
        reqAt = isResume ? p.resumeRequestedAt : p.pauseRequestedAt;

        actionButtons = `
          <button class="btn-primary" style="background:var(--danger); border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="approvePause('${p.id}')">同意</button>
          <button class="action-btn" style="padding:4px 8px; font-size:12px; width:auto;" onclick="rejectPause('${p.id}')">退回</button>
        `;
      } 
      else if (isPendingApproval) {
        if (p.createdAt?.toDate) {
          reqAt = p.createdAt.toDate().toLocaleString('zh-TW', { hour12: false });
        } else {
          reqAt = p.approvalHistory && p.approvalHistory[0]?.time ? p.approvalHistory[0].time : '-';
        }

        // 🌟 動態統計該專案目前有多少位「待確認接收」的子專案負責人與子專案名稱
        const pendingAssignees = new Set();
        const pendingSubProjects = new Set();
        (p.tasks || []).forEach(t => {
            if (t.isSubProjectTask && t.isPendingAcceptance && t.assigneeName && t.assigneeId !== p.ownerId) {
                pendingAssignees.add(t.assigneeName);
                if (t.parentSubProject) pendingSubProjects.add(t.parentSubProject);
            }
        });
        const isMultiAssign = pendingSubProjects.size > 1;

        if (cfg.isApplyCollab) {
          if (cfg.currentAssigneeUid === myUid) {
            noticeMsg = `<span style="color:var(--primary); font-weight:600;">📦 您已被指派了協作專案【${p.title}】，請確認是否同意承接</span>`;
          } else if (currentUserData.role === 'staff') {
            noticeMsg = `<span style="color:var(--danger); font-weight:600;">🚨 您已被指派協作專案，請確認接收。</span>`;
          } else {
            noticeMsg = `<span style="color:var(--danger); font-weight:600;">🚨 申請協作專案作業，請主管確認後簽核。</span>`;
          }
          typeLabel = '<span class="pill" style="background:#dbeafe; color:#1e40af; font-weight:bold;">👑 協作指派審核</span>';
        } else {
          noticeMsg = `<span style="color:#d97706; font-weight:600;">👑 專案開案簽核申請</span>`;
          typeLabel = '<span class="pill" style="background:#fef3c7; color:#92400e; font-weight:bold;">👑 專案開案簽核</span>';
        }

        reqBy = p.ownerName || '未知';

        // 🌟 動態修正顯示的說明，並將「子專案名稱」與「指派人員」標示為藍色
        if (cfg.isApplyCollab && pendingSubProjects.size > 0) {
            const subProjStr = `<span style="color:#2563eb; font-weight:600;">${Array.from(pendingSubProjects).join('、')}</span>`;
            const assigneesStr = `<span style="color:#2563eb; font-weight:600;">${Array.from(pendingAssignees).join('、')}</span>`;
            if (isMultiAssign) {
                reqReason = `包含 ${pendingSubProjects.size} 個跨部門子專案 (${subProjStr})，分別指派至：${assigneesStr}，待主管審核核准。`;
            } else {
                reqReason = `跨部門子專案【${subProjStr}】指派至：${assigneesStr}，待主管審核核准。`;
            }
        } else {
            reqReason = cfg.approvalDesc || (p.approvalHistory && p.approvalHistory[0]?.remark) || p.title || '無說明';
        }

        if (cfg.isApplyCollab) {
          if (cfg.currentAssigneeUid === myUid) {
            const mySubTask = (p.tasks || []).find(t => t.assigneeId === myUid && t.isSubProjectTask);
            const subName = mySubTask ? mySubTask.parentSubProject : (p.title || '');

            actionButtons = `
              <button class="action-btn" style="background:#10b981; color:#fff; border:none; padding:4px 10px; font-size:12px; width:auto; margin-right:4px; font-weight:bold;" onclick="acceptSubProjectAssignment('${p.id}', '${subName}')">同意</button>
              <button class="action-btn danger" style="padding:4px 10px; font-size:12px; width:auto; font-weight:bold;" onclick="rejectSubProjectAssignment('${p.id}', '${subName}')">拒絕</button>
            `;
          } else {
            const dispatchBtn = (currentUserData.role !== 'staff') 
              ? `<button class="action-btn" style="background:#3b82f6; color:#fff; border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="openDispatchModal('${p.id}')">重新指派</button>` 
              : '';

            // 🌟 根據子專案數量自動切換「全部同意」或「同意指派」
            const approveBtnText = isMultiAssign ? "全部同意" : "同意指派";

            actionButtons = `
              ${dispatchBtn}
              <button class="action-btn" style="background:transparent; color:#059669; border:1px solid #059669; padding:4px 8px; font-size:12px; width:auto; margin-right:4px; font-weight:bold;" onclick="approveProjectApproval('${p.id}')">${approveBtnText}</button>
              <button class="action-btn" style="background:#10b981; color:#fff; border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="selfAcceptCollabProject('${p.id}')">承接</button>
              <button class="action-btn danger" style="padding:4px 8px; font-size:12px; width:auto;" onclick="rejectProjectApproval('${p.id}')">退回</button>
            `;
          }
        } else {
          actionButtons = `
            <button class="action-btn" style="background:#10b981; color:#fff; border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="approveProjectApproval('${p.id}')">✅ 同意開案</button>
            <button class="action-btn danger" style="padding:4px 8px; font-size:12px; width:auto;" onclick="rejectProjectApproval('${p.id}')">❌ 退回</button>
          `;
        }
      }
      
      const tr = document.createElement("tr");
      tr.style.borderBottom = "1px solid var(--border-light)";
      tr.style.backgroundColor = isRejected ? "#fff5f5" : "#fffbfb";
      tr.innerHTML = `
        <td style="padding: 12px 8px;">
            <span style="color:var(--primary); font-weight:bold; cursor:pointer; text-decoration:underline;" 
                  onclick="window.viewProjectFromNotif('${p.ownerId}', '${p.ownerName || '人員'}', '${p.id}', '${p.status}')" 
                  title="點擊前往查看專案細項">
                ${p.title}
            </span>
        </td>
        <td style="padding: 12px 8px;">${noticeMsg}</td>
        <td style="padding: 12px 8px;"><span class="pill" style="background:#eff6ff; color:#1e40af;">${reqBy}</span></td>
        <td style="padding: 12px 8px;">${typeLabel}</td>
        <td style="padding: 12px 8px;"><span style="font-size:12px; color:var(--text-muted);">${reqAt}</span></td>
        <td style="padding: 12px 8px; word-break: break-all; color: var(--text-muted);">${reqReason}</td>
        <td style="padding: 12px 8px; text-align: center; white-space: nowrap;">
          ${actionButtons}
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  if (historyTbody) {
    historyTbody.innerHTML = "";
    let allLogs = [];
    allProjectsData.forEach(p => {
        if (p.auditLogs) {
            p.auditLogs.forEach(log => allLogs.push({ 
                projId: p.id, 
                ownerId: p.ownerId, 
                ownerName: p.ownerName || '人員', 
                title: p.title, 
                ...log 
            }));
        }
        if (p.approvalHistory && p.approvalHistory.length > 1) {
          p.approvalHistory.slice(1).forEach(h => {
            allLogs.push({
              projId: p.id,
              ownerId: p.ownerId,
              ownerName: p.ownerName || '人員',
              title: p.title,
              time: h.time,
              action: h.step,
              manager: h.operatorName,
              reqBy: p.ownerName,
              reqAt: p.approvalHistory[0]?.time || '-',
              reqStart: '-',
              reqReason: h.remark || '-'
            });
          });
        }
    });
    allLogs.sort((a, b) => new Date((b.time||'').replace(/-/g, '/')) - new Date((a.time||'').replace(/-/g, '/')));
    
    allLogs.forEach(log => {
      let actionStyle = (log.action.includes('同意') || log.action.includes('承接')) ? 'color:var(--success);font-weight:bold;' : log.action.includes('退回') ? 'color:var(--danger);font-weight:bold;' : 'color:var(--primary);font-weight:bold;';
      let delBtnHtml = `<button class="action-btn danger" style="padding: 2px 6px; font-size: 11px;" onclick="deleteAuditLog('${log.projId}', '${log.time}', '${log.action}')">刪除</button>`;

      const tr = document.createElement("tr");
      tr.style.borderBottom = "1px solid var(--border-light)";
      tr.innerHTML = `
        <td style="padding: 10px 8px;"><span style="font-size:12px; color:#475569;">${log.time}</span></td>
        <td style="padding: 10px 8px;">
          <span style="color:var(--primary); font-weight:bold; cursor:pointer;" 
                onclick="switchViewingUser('${log.ownerId}', '${log.ownerName}'); switchNav('tab-projects', '專案進度', document.querySelector('li[onclick*=\\'tab-projects\\']')); setTimeout(() => selectProject('${log.projId}'), 150);" 
                title="點擊前往查看此專案">
            ${log.title}
          </span>
        </td>
        <td style="padding: 10px 8px;"><span style="${actionStyle}">${log.action}</span></td>
        <td style="padding: 10px 8px;"><span class="pill" style="background:#f1f5f9; color:#334155;">${log.manager}</span></td>
        <td style="padding: 10px 8px;">
          <span class="pill" style="background:#eff6ff; color:#1e40af; margin-bottom:2px; display:inline-block;">${log.reqBy || '-'}</span><br>
          <span style="font-size:11px; color:#94a3b8;">${log.reqAt || '-'}</span>
        </td>
        <td style="padding: 10px 8px;"><strong style="color:var(--danger); font-size:12px;">${log.reqStart || '-'}</strong></td>
        <td style="padding: 10px 8px; word-break:break-all; color:var(--text-muted); font-size:12px;">${log.reqReason || '-'}</td>
        <td style="padding: 10px 8px; text-align: center;">${delBtnHtml}</td>
      `;
      historyTbody.appendChild(tr);
    });
  }
};

window.deleteAuditLog = async (projId, logTime, logAction) => {
  if (currentUserData.role !== 'admin' && currentUserData.role !== 'top_manager') {
    return alert("權限不足：只有系統管理員或高級主管可以刪除歷史紀錄！");
  }
  if (!confirm("⚠️ 確定要刪除這筆歷史操作紀錄嗎？刪除後將無法復原。")) return;

  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj || !proj.auditLogs) return;

  const newLogs = proj.auditLogs.filter(log => !(log.time === logTime && log.action === logAction));

  try {
    await updateDoc(doc(db, "projects", projId), { auditLogs: newLogs });
  } catch (err) {
    alert("刪除失敗：" + err.message);
  }
};

window.openResumeModal = (projId) => {
  document.getElementById("resume-proj-id").value = projId;
  const todayStr = getTodayStr();
  const dateInput = document.getElementById("resume-date-input");
  dateInput.value = todayStr;
  dateInput.min = todayStr;
  document.getElementById("resume-request-modal").classList.add("active");
};

window.closeResumeModal = () => document.getElementById("resume-request-modal").classList.remove("active");

window.submitResumeRequest = async () => {
  const projId = document.getElementById("resume-proj-id").value;
  const resumeDate = document.getElementById("resume-date-input").value;
  
  if (!resumeDate) return alert("請選擇預計恢復日期！");

  const proj = allProjectsData.find(p => p.id === projId);
  const myName = currentUserData.name || auth.currentUser?.email?.split('@')[0] || "人員";

  try {
    await updateDoc(doc(db, "projects", projId), {
      status: "resume_requested",
      resumeRequestedDate: resumeDate,
      resumeRequestedBy: myName,
      resumeRequestedAt: getNowTimeStr(),
      lastResumeRequestedUid: auth.currentUser.uid
    });

    // 🌟 發送 Mail 通知所有最高級主管 (top_manager) 與管理員 (admin)
    sendNotificationEmail({
      targetRole: 'top_manager',
      projTitle: proj?.title || '未命名專案',
      type: '專案恢復執行審核通知',
      reason: `申請同仁：${myName}\n預計恢復執行日期：${resumeDate}`,
      senderName: myName
    });

    window.closeResumeModal(); 
    alert("已送出恢復執行申請，並已寄發信件通知最高級主管與管理員審核！");
  } catch (err) {
    alert("送出失敗：" + err.message);
  }
};

window.openEditRemarkModal = async (projId, taskIndex, targetTimestamp) => {
    const proj = allProjectsData.find(p => p.id === projId);
    if (!proj || !proj.tasks[taskIndex]) return;
    const task = proj.tasks[taskIndex];
    if (!task.history || task.history.length === 0) return;

    const targetHist = task.history.find(h => h.timestamp === targetTimestamp);
    if (!targetHist) return alert("找不到此筆歷史紀錄！");

    let currentRemark = targetHist.delayReason || targetHist.remark || "";
    const newRemark = await window.openCustomPrompt(
        "✏️ 修改原因", 
        "修改紀錄的備註 / Delay 內容：", 
        false, 
        currentRemark
    );
    
    if (newRemark === null) return;

    targetHist.remark = newRemark;
    if (targetHist.delayReason !== undefined && targetHist.delayReason !== null && targetHist.delayReason !== "") {
        targetHist.delayReason = newRemark;
    }
    
    if (task.history[task.history.length - 1].timestamp === targetTimestamp && task.delayReason) {
        task.delayReason = newRemark;
    }

    try {
        await updateDoc(doc(db, "projects", projId), { tasks: proj.tasks });
        alert("✅ 內容修改成功！");
    } catch (err) {
        alert("修改失敗：" + err.message);
    }
};

window.addPreFilledInnerSubTask = (container, name, start, days, end, isApproval) => {
   const div = document.createElement('div');
   div.className = isApproval ? "sub-task-item is-approval-task" : "sub-task-item normal-sub-task";
   div.style.cssText = "display:flex; gap:6px; align-items:center;";
   
   if (isApproval) {
       div.innerHTML = `
          <span style="font-size:12px; color:var(--danger); font-weight:bold; width:20px;"></span>
          <input type="text" class="input-control sub-task-name" value="${name}" readonly style="flex:2; background:#fef2f2; color:var(--danger); font-weight:bold; border-color:#fca5a5;">
          <input type="date" class="input-control sub-task-start" value="${start}" onchange="onTaskStartChange(this, null); window.syncSubTasksDate(this)" style="flex:1;">
          <input type="number" class="input-control sub-task-days" value="${days}" placeholder="天數" oninput="onTaskDaysChange(this, null, null)" style="width:60px;">
          <input type="date" class="input-control sub-task-end" value="${end}" onchange="onTaskEndChange(this, null, null)" style="flex:1;">
        `;
   } else {
       div.innerHTML = `
          <span style="font-size:12px; font-weight:bold; width:20px;"></span>
          <input type="text" class="input-control sub-task-name" placeholder="子細項名稱" value="${name}" style="flex:2;">
          <input type="date" class="input-control sub-task-start" value="${start}" style="flex:1;" onchange="onTaskStartChange(this, null)">
          <input type="number" class="input-control sub-task-days" value="${days}" placeholder="天" style="width:60px;" oninput="onTaskDaysChange(this, null, null)">
          <input type="date" class="input-control sub-task-end" value="${end}" style="flex:1;" onchange="onTaskEndChange(this, null, null)">
          <button type="button" class="btn-close" style="font-size:14px; color:var(--danger);" onclick="const c = this.closest('.sub-tasks-container'); this.parentElement.remove(); window.updateSubTaskNumbers(c);">×</button>
       `;
   }
   container.appendChild(div);
   window.updateSubTaskNumbers(container);
};

window.addSubProjectRow = (defaultName = "", defaultAssignee = "", subTasks = [], mode = "sequential") => {
  if (typeof defaultName !== 'string') defaultName = "";
  if (typeof defaultAssignee !== 'string') defaultAssignee = "";

  // 雙重容器容錯：不論頁面容器叫哪一個都能正常掛載
  const container = document.getElementById("task-list-container") || document.getElementById("subprojects-container"); 
  if (!container) {
    console.error("找不到子專案容器元素！");
    return alert("⚠️ 找不到子專案掛載容器 (task-list-container / subprojects-container)");
  }

  let assigneeOptions = getSubProjectAssigneeOptions(defaultAssignee);

  const div = document.createElement('div'); 
  div.className = "form-row subproject-row"; 
  div.style.cssText = "margin-bottom: 8px; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 6px; padding: 10px; flex-direction: column; gap: 8px;";
  
  // 🌟 這裡把誤刪的內部 HTML 補回來，並且確保選人時會觸發 onSubProjectAssigneeChange (卷宗邏輯)
  div.innerHTML = `
    <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
      <span style="font-weight:bold; color:#d97706; white-space:nowrap;">📦 子專案</span>
      <div class="form-group" style="margin:0; flex:2; min-width:140px;">
        <input type="text" class="input-control task-name subproject-name" placeholder="子專案名稱 (例: 零件採購)" value="${defaultName}">
      </div>

      <!-- 🌟 時間同步開關 (草稿規劃專用) -->
      <label style="display:inline-flex; align-items:center; gap:4px; font-size:12px; font-weight:bold; color:#1d4ed8; cursor:pointer; white-space:nowrap; background:#eff6ff; padding:4px 8px; border-radius:4px; border:1px solid #bfdbfe;">
        <input type="checkbox" class="subproject-sync-date" style="cursor:pointer;">
        🔄 時間同步
      </label>

      <!-- 🌟 觸發綁定：選擇人員時自動觸發 onSubProjectAssigneeChange -->
      <div class="form-group" style="margin:0; flex:1; min-width:140px;">
        <select class="input-control subproject-assignee" onchange="window.onSubProjectAssigneeChange(this)">
           ${assigneeOptions}
        </select>
      </div>
      <div style="display:flex; gap:4px; margin:0; flex-shrink:0;">
        <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, -1)" title="上移">↑</button>
        <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, 1)" title="下移">↓</button>
        <button type="button" class="action-btn danger" onclick="this.closest('.subproject-row').remove()" style="padding:6px 10px;">X</button>
      </div>
    </div>
    <div class="sub-tasks-container" style="margin-left: 20px; border-left: 2px solid #fcd34d; padding-left: 10px; display:flex; flex-direction:column; gap:6px;">
    </div>
    <button type="button" class="action-btn" onclick="window.addInnerSubTask(this)" style="margin-left: 30px; font-size: 11px; padding: 2px 8px; width: fit-content; border-color:#fcd34d; color:#b45309;">+ 追加子細項</button>
  `;

  container.appendChild(div);
  
  const tasksContainer = div.querySelector('.sub-tasks-container');
  if (Array.isArray(subTasks) && subTasks.length > 0) {
      subTasks.forEach(st => {
         let sDays = mode === 'free' ? 1 : (st.days || 1);
         if (window.addPreFilledInnerSubTask) {
           window.addPreFilledInnerSubTask(tasksContainer, st.name, "", sDays, "", st.isApproval);
         }
      });
  }

  // 🌟 初始化檢查：若預設指派的就是「卷宗人員」，自動插入「簽核送審」
  setTimeout(() => {
      const assigneeSelect = div.querySelector('.subproject-assignee');
      if (assigneeSelect) window.onSubProjectAssigneeChange(assigneeSelect);
  }, 50);
};

// 🌟 萬用追加子細項函式 (同時相容彈窗與頁面容器，支援時間同步與排序)
window.addInnerSubTask = window.addSubTaskItem = function(btn) {
  try {
    // 1. 尋找目標容器
    const parentRow = btn.closest('#add-subproject-container') || btn.closest('.subproject-row') || btn.closest('.tpl-subproject-row');
    let tasksContainer = parentRow ? parentRow.querySelector('.sub-tasks-container') : null;

    // 若找不到容器，自動在按鈕前動態建立一個
    if (!tasksContainer) {
      tasksContainer = document.createElement('div');
      tasksContainer.className = 'sub-tasks-container';
      tasksContainer.style.cssText = "padding-left:14px; border-left:3px solid #fde68a; margin:10px 0 10px 8px; display:flex; flex-direction:column; gap:8px;";
      btn.parentNode.insertBefore(tasksContainer, btn);
    }

    // 2. 計算預設起始日、天數與結束日（支援「時間同步」與「接續時間」）
    let defaultStart = (typeof getTodayStr === 'function') ? getTodayStr() : new Date().toISOString().split('T')[0];
    let defaultEnd = defaultStart;
    let defaultDays = 1;

    // 檢查彈窗或本列中是否勾選了「時間同步」
    const syncCheckbox = parentRow?.querySelector('.subproject-sync-date') || document.getElementById('modal-subproject-sync-date');
    const isSyncDate = syncCheckbox ? syncCheckbox.checked : false;

    const existingItems = tasksContainer.querySelectorAll('.sub-task-item');
    if (existingItems.length > 0) {
      const lastItem = existingItems[existingItems.length - 1];
      const lastStartInput = lastItem.querySelector('.sub-task-start');
      const lastDaysInput = lastItem.querySelector('.sub-task-days');
      const lastEndInput = lastItem.querySelector('.sub-task-end');

      if (isSyncDate) {
        // 🌟 勾選「時間同步」：完全拷貝上一筆細項的開始日、天數與結束日
        if (lastStartInput && lastStartInput.value) defaultStart = lastStartInput.value;
        if (lastDaysInput && lastDaysInput.value) defaultDays = parseInt(lastDaysInput.value) || 1;
        if (lastEndInput && lastEndInput.value) defaultEnd = lastEndInput.value;
      } else {
        // 🌟 未勾選：維持順延接續（跳至下一工作日）
        if (lastEndInput && lastEndInput.value) {
          if (typeof getNextWorkingDayStr === 'function') {
            defaultStart = getNextWorkingDayStr(lastEndInput.value);
          } else {
            const nextD = new Date(lastEndInput.value.replace(/-/g, '/'));
            nextD.setDate(nextD.getDate() + 1);
            const y = nextD.getFullYear();
            const m = String(nextD.getMonth() + 1).padStart(2, '0');
            const d = String(nextD.getDate()).padStart(2, '0');
            defaultStart = `${y}-${m}-${d}`;
          }
          defaultEnd = defaultStart;
          defaultDays = 1;
        }
      }
    }

    // 3. 建立細項 DOM 元素 (包含上下排序、同步變數與安全日期限制)
    const div = document.createElement('div');
    div.className = "sub-task-item";
    div.style.cssText = "display:flex; gap:6px; align-items:center; margin-bottom:8px;";
    div.innerHTML = `
      <span class="sub-task-num" style="font-size:13px; color:#b45309; font-weight:bold; width:22px; text-align:center;"></span>
      <input type="text" class="input-control sub-task-name" placeholder="請輸入細項工作名稱..." style="flex:2; padding:6px 10px; font-size:13px;" required>
      <input type="date" class="input-control sub-task-start" value="${defaultStart}" style="flex:1; padding:6px 8px; font-size:13px;" 
             onchange="if(typeof onTaskStartChange==='function') onTaskStartChange(this, null)">
      <input type="number" class="input-control sub-task-days" value="${defaultDays}" min="1" placeholder="天數" style="width:55px; padding:6px 4px; font-size:13px; text-align:center;" 
             oninput="if(typeof onTaskDaysChange==='function') onTaskDaysChange(this, null, null)">
      <input type="date" class="input-control sub-task-end" value="${defaultEnd}" min="${defaultStart}" style="flex:1; padding:6px 8px; font-size:13px;" 
             onchange="if(typeof onTaskEndChange==='function') onTaskEndChange(this, null, null)">
      <div style="display:flex; gap:3px; margin:0; flex-shrink:0;">
        <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, -1)" title="上移" style="padding:2px 6px; font-size:11px;">↑</button>
        <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, 1)" title="下移" style="padding:2px 6px; font-size:11px;">↓</button>
        <button type="button" class="action-btn danger" onclick="const c = this.closest('.sub-tasks-container'); this.closest('.sub-task-item').remove(); if(typeof updateSubTaskNumbers==='function') updateSubTaskNumbers(c);" style="padding:3px 8px; font-size:11px; cursor:pointer;">✕</button>
      </div>
    `;

    tasksContainer.appendChild(div);

    // 🌟 4. 雙重相容刷新序號 (1., 2., 3.)
    if (typeof window.updateSubTaskNumbers === 'function') {
      window.updateSubTaskNumbers(tasksContainer);
    } else if (typeof window.recalcSubTaskNumbers === 'function') {
      window.recalcSubTaskNumbers();
    }
  } catch (err) {
    console.error("追加子細項執行失敗:", err);
    alert("追加細項時發生錯誤: " + err.message);
  }
};

// 🌟 自動編號輔助工具
window.recalcSubTaskNumbers = function() {
  document.querySelectorAll('.sub-tasks-container').forEach(container => {
    let count = 1;
    container.querySelectorAll('.sub-task-item').forEach(item => {
      const numSpan = item.querySelector('.sub-task-num');
      if (numSpan) {
        if (item.classList.contains('is-approval-task')) {
          numSpan.innerText = '★';
        } else {
          numSpan.innerText = `${count++}.`;
        }
      }
    });
  });
};

// 🌟 子細項序號自動重編 (防呆工具)
window.updateSubTaskNumbers = function(containerOrChild) {
  const container = containerOrChild.classList?.contains('sub-tasks-container') 
    ? containerOrChild 
    : (containerOrChild.closest ? containerOrChild.closest('.sub-tasks-container') : null);
  if (!container) return;

  const items = container.querySelectorAll('.sub-task-item');
  let count = 1;
  items.forEach(item => {
    const numSpan = item.querySelector('.sub-task-num');
    if (!numSpan) return;
    if (item.classList.contains('is-approval-task')) {
      numSpan.innerText = '★';
    } else {
      numSpan.innerText = `${count++}.`;
    }
  });
};

window.addTemplateSubProjectRow = (defaultName = "", defaultAssignee = "", subTasks = []) => {
    const container = document.getElementById("edit-tpl-tasks-container");
    if (!container) return;
    
    let assigneeOptions = getSubProjectAssigneeOptions(defaultAssignee);
    const hasApproval = Array.isArray(subTasks) && subTasks.some(st => st.isApproval);

    const div = document.createElement('div');
    div.className = "form-row tpl-subproject-row"; 
    div.style.cssText = "margin-bottom: 8px; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 6px; padding: 10px; flex-direction: column; gap: 8px;";

    // 🌟 把消失的 HTML 結構補回來，並加上卷宗觸發邏輯
    div.innerHTML = `
      <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
        <span style="font-weight:bold; color:#d97706; white-space:nowrap;">📦 子專案</span>
        <div class="form-group" style="margin:0; flex:2; min-width:140px;">
          <input type="text" class="input-control task-name subproject-name" placeholder="子專案名稱 (例: 零件採購)" value="${defaultName}">
        </div>

        <!-- 🌟 時間同步開關 (草稿規劃專用) -->
        <label style="display:inline-flex; align-items:center; gap:4px; font-size:12px; font-weight:bold; color:#1d4ed8; cursor:pointer; white-space:nowrap; background:#eff6ff; padding:4px 8px; border-radius:4px; border:1px solid #bfdbfe;">
          <input type="checkbox" class="subproject-sync-date" style="cursor:pointer;">
          🔄 時間同步
        </label>

        <!-- 🌟 觸發綁定：選擇人員時自動觸發 onSubProjectAssigneeChange -->
        <div class="form-group" style="margin:0; flex:1; min-width:140px;">
            <select class="input-control subproject-assignee" onchange="window.onSubProjectAssigneeChange(this)">
               ${assigneeOptions}
            </select>
        </div>
        <div style="display:flex; gap:4px; margin:0; flex-shrink:0;">
          <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, -1)" title="上移">↑</button>
          <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, 1)" title="下移">↓</button>
          <button type="button" class="action-btn danger" onclick="this.closest('.tpl-subproject-row').remove()" style="padding:8px 10px;">X</button>
        </div>
      </div>
      <div class="sub-tasks-container" style="margin-left: 20px; border-left: 2px solid #fcd34d; padding-left: 10px; display:flex; flex-direction:column; gap:6px;">
      </div>
      <button type="button" class="action-btn" onclick="window.addInnerSubTask(this)" style="margin-left: 30px; font-size: 11px; padding: 2px 8px; width: fit-content; border-color:#fcd34d; color:#b45309;">+ 追加子細項</button>
    `;

    container.appendChild(div);

    const tasksContainer = div.querySelector('.sub-tasks-container');
    if (subTasks && subTasks.length > 0) {
        subTasks.forEach(st => {
           window.addPreFilledInnerSubTask(tasksContainer, st.name, st.start, st.days, st.end, st.isApproval);
        });
    }

    // 🌟 初始化檢查：若預設指派的就是「卷宗人員」，自動插入「簽核送審」
    setTimeout(() => {
        const assigneeSelect = div.querySelector('.subproject-assignee');
        if (assigneeSelect) window.onSubProjectAssigneeChange(assigneeSelect);
    }, 50);
};

// 🌟 1. 停用選人自動塞細項（選擇任何人員都不再自動產生「協作流程」）
window.onSubProjectAssigneeChange = () => {};

// 🌟 核心邏輯：選擇人員時自動偵測對方是否為「卷宗」人員，自動插入或移除「簽核送審」
window.onSubProjectAssigneeChange = (selectElem) => {
    const row = selectElem.closest('.subproject-row') || selectElem.closest('.tpl-subproject-row') || selectElem.closest('#add-subproject-container');
    if (!row) return;
    const tasksContainer = row.querySelector('.sub-tasks-container');
    if (!tasksContainer) return;

    const existingApproval = tasksContainer.querySelector('.is-approval-task');
    const uid = selectElem.value;
    
    // 找出選擇的同仁，判定是否為「卷宗」人員
    const targetUser = allUsersList.find(u => u.uid === uid);
    const isDossier = targetUser ? targetUser.isDossier : false;

    if (isDossier) {
        // 如果是卷宗人員，且目前沒有「簽核送審」，則強制在第一行插入
        if (!existingApproval) {
            let defaultStart = getTodayStr();
            const projStartInput = document.getElementById("p-start");
            if (projStartInput && projStartInput.value) defaultStart = projStartInput.value;

            const div = document.createElement('div');
            div.className = "sub-task-item is-approval-task";
            div.style.cssText = "display:flex; gap:6px; align-items:center; margin-bottom:6px;";
            div.innerHTML = `
              <span style="font-size:12px; color:var(--danger); font-weight:bold; width:20px;"></span>
              <input type="text" class="input-control sub-task-name" value="簽核送審" readonly style="flex:2; background:#fef2f2; color:var(--danger); font-weight:bold; border-color:#fca5a5;">
              <input type="date" class="input-control sub-task-start" value="${defaultStart}" onchange="onTaskStartChange(this, null); window.syncSubTasksDate(this)" style="flex:1;">
              <input type="number" class="input-control sub-task-days" value="1" min="1" placeholder="天數" oninput="onTaskDaysChange(this, null, null); window.syncSubTasksDate(this)" style="width:60px;">
              <input type="date" class="input-control sub-task-end" value="${defaultStart}" onchange="onTaskEndChange(this, null, null); window.syncSubTasksDate(this)" style="flex:1;">
            `;
            tasksContainer.insertBefore(div, tasksContainer.firstChild);
            window.syncSubTasksDate(div.querySelector('.sub-task-end'));
        }
    } else {
        // 如果不是卷宗人員，自動移除「簽核送審」
        if (existingApproval) {
            existingApproval.remove();
        }
    }
    window.updateSubTaskNumbers(tasksContainer);
};

// 🌟 3. 採購「簽核送審」完成日連動後續細項起始日
window.syncSubTasksDate = (triggerInput) => {
    const container = triggerInput.closest('.sub-tasks-container');
    if (!container) return;
    const approvalTask = container.querySelector('.is-approval-task');
    if (!approvalTask) return;
    const approvalEndInput = approvalTask.querySelector('.sub-task-end');
    if (!approvalEndInput || !approvalEndInput.value) return;

    const nextWorkDay = getNextWorkingDayStr(approvalEndInput.value);
    const taskRows = container.querySelectorAll('.sub-task-item:not(.is-approval-task)');
    taskRows.forEach(row => {
        const startInput = row.querySelector('.sub-task-start');
        const daysInput = row.querySelector('.sub-task-days');
        const endInput = row.querySelector('.sub-task-end');
        if (startInput) {
            startInput.value = nextWorkDay;
            if (daysInput && endInput) {
                const days = parseInt(daysInput.value) || 1;
                // 🌟 修正原本錯誤的 addWorkingDays，改為系統已有的 calculateEndDateByDays
                endInput.value = calculateEndDateByDays(nextWorkDay, days);
            }
        }
    });
};

window.updateSubTaskNumbers = (container) => {
    if (!container) return;
    const items = container.querySelectorAll('.sub-task-item');
    items.forEach((item, idx) => {
        const span = item.querySelector('span');
        if (span) {
            span.innerText = (idx + 1) + ".";
            span.style.color = item.classList.contains('is-approval-task') ? "var(--danger)" : "var(--text-muted)";
        }
    });
};

// 🌟 追加子專案彈窗（修復背景重繪導致專案 ID 遺失問題）
window.openAddSubProjectModal = () => {
    // 1. 開啟時立刻鎖定目前選取的專案 ID
    const currentTargetProjId = selectedProjectId;
    if (!currentTargetProjId || currentTargetProjId === 'SUMMARY') {
        return alert("請先選取要追加子專案的主專案！");
    }

    const modal = document.getElementById("general-edit-modal");
    const form = document.getElementById("general-edit-form");
    const modalBox = modal?.querySelector('.modal-box');
    
    if (!modal || !form) return alert("找不到彈窗容器！");

    if (modalBox) {
        modalBox.style.maxWidth = "960px";
        modalBox.style.width = "90vw";
        modalBox.style.minHeight = "480px";
        modalBox.style.maxHeight = "85vh";
        modalBox.style.overflowY = "auto";
        modalBox.style.display = '';
    }

    document.getElementById("general-edit-title").innerText = `📦 追加新子專案`;
    const assigneeOptions = getSubProjectAssigneeOptions(auth.currentUser?.uid || "");

    form.innerHTML = `
      <!-- 🌟 關鍵修正：將專案 ID 牢牢記在彈窗中，不再受全域變數跳回 SUMMARY 影響 -->
      <input type="hidden" id="modal-subproject-target-proj-id" value="${currentTargetProjId}">

      <div id="add-subproject-container" class="subproject-row" style="background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:16px;">
        <div style="display:flex; gap:12px; align-items:center; margin-bottom:14px; flex-wrap:wrap;">
          <span style="font-weight:bold; color:var(--primary); font-size:15px; white-space:nowrap;">📦 子專案名稱</span>
          <input type="text" id="modal-subproject-name" class="input-control subproject-name" placeholder="請輸入子專案名稱 (必填)" style="flex:2; min-width:180px; font-size:14px;" required>

          <label style="display:inline-flex; align-items:center; gap:6px; font-size:13px; font-weight:bold; color:#1d4ed8; cursor:pointer; white-space:nowrap; background:#eff6ff; padding:6px 12px; border-radius:4px; border:1px solid #bfdbfe;">
            <input type="checkbox" id="modal-subproject-sync-date" class="subproject-sync-date" style="cursor:pointer; width:16px; height:16px;">
            🔄 時間同步
          </label>
          
          <!-- 🌟 補上 onchange 事件 -->
          <select id="modal-subproject-assignee" class="input-control subproject-assignee" onchange="window.onSubProjectAssigneeChange(this)" style="flex:1; min-width:180px; font-size:14px;">
            ${assigneeOptions}
          </select>
        </div>
        
        <div class="sub-tasks-container" style="padding-left:14px; border-left:3px solid #fde68a; margin-left:8px; display:flex; flex-direction:column; gap:8px;"></div>
        
        <div style="margin-top:12px; padding-left:14px;">
          <button type="button" class="action-btn" onclick="window.addInnerSubTask(this)" style="padding:6px 14px; font-size:13px; background:#fff; font-weight:bold; cursor:pointer; border:1px solid #cbd5e1;">+ 追加子細項</button>
        </div>
      </div>
      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:20px;">
        <button type="button" class="action-btn" style="padding:8px 20px; font-size:14px;" onclick="closeGeneralEditModal()">取消</button>
        <button type="button" class="btn-primary" style="width:auto; padding:8px 24px; font-size:14px;" onclick="event.preventDefault(); submitAddSubProject();">確認新增</button>
      </div>
    `;

    const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
      b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
    );
    const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
    if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
      defaultFooter.style.display = "none";
    }

    modal.classList.add("active");

    // 🌟 新增：初始化檢查，若預設負責人就是卷宗人員，自動觸發插入「簽核送審」
    setTimeout(() => {
        const assigneeSelect = document.getElementById("modal-subproject-assignee");
        if (assigneeSelect) window.onSubProjectAssigneeChange(assigneeSelect);
    }, 50);
};
window.closeAddSubProjectModal = () => {
    document.getElementById("project-subproject-modal").classList.remove("active");
};

window.submitAddSubProject = async () => {
  try {
    // 🌟 1. 優先精準鎖定彈窗內專屬 ID，抓取當前輸入的文字
    const nameInput = document.getElementById("modal-subproject-name") || 
                      document.querySelector("#general-edit-form .subproject-name");
    const subProjName = nameInput ? nameInput.value.trim() : "";
    
    if (!subProjName) return alert("請輸入子專案名稱！");

    // 🌟 2. 取得指派負責人
    const assigneeSelect = document.getElementById("modal-subproject-assignee") || 
                           document.querySelector("#general-edit-form .subproject-assignee");
    let assigneeId = auth.currentUser?.uid || "";
    let assigneeName = currentUserData.name || auth.currentUser?.email?.split('@')[0] || "本人";

    if (assigneeSelect && assigneeSelect.value) {
      assigneeId = assigneeSelect.value;
      const opt = assigneeSelect.options[assigneeSelect.selectedIndex];
      assigneeName = opt ? opt.text.split(' ')[0] : assigneeName;
    }

    const ts = new Date().toLocaleString('zh-TW', { hour12: false });
    const todayStr = getTodayStr();
    const currentUserName = currentUserData.name || auth.currentUser?.email?.split('@')[0] || "人員";
    const myDept = currentUserData.dept || "設計部";

    // 🌟 3. 跨部門判斷
    let isCrossDept = false;
    let targetDept = myDept;
    if (assigneeId && assigneeId !== auth.currentUser?.uid) {
      const targetUser = allUsersList.find(u => u.uid === assigneeId);
      targetDept = targetUser ? (targetUser.dept || "設計部") : myDept;
      if (targetDept !== myDept) {
        isCrossDept = true;
      }
    }

    const isPending = (assigneeId !== auth.currentUser?.uid);

    // 🌟 4. 鎖定當前彈窗內的細項容器
    const formModal = document.getElementById("general-edit-form");
    const taskItems = formModal ? formModal.querySelectorAll('.sub-task-item') : [];
    const newTasks = [];

    for (let subRow of taskItems) {
      const nameEl = subRow.querySelector('.sub-task-name');
      const startEl = subRow.querySelector('.sub-task-start');
      const endEl = subRow.querySelector('.sub-task-end');

      const sName = nameEl ? nameEl.value.trim() : "";
      const sStart = startEl ? startEl.value : "";
      const sEnd = endEl ? endEl.value : "";

      if (!sName) continue; // 忽略空白細項
      if (!sStart || !sEnd) return alert(`子細項 [${sName}] 不可有空白日期！`);
      if (sStart > sEnd) return alert(`子細項 [${sName}] 的起始日不可大於完成日！`);

      let passedDays = (todayStr >= sStart) ? getWorkingDays(sStart, todayStr) : 0;

      newTasks.push({
        name: `[${subProjName}] ${sName}`,
        start: sStart,
        end: sEnd,
        progress: 0,
        isCompleted: false,
        completedAt: null,
        delayReason: "",
        lastUpdatedAt: ts,
        reportedCompleted: false,
        assigneeId: assigneeId,
        assigneeName: assigneeName,
        isSubProjectTask: true,
        parentSubProject: subProjName,
        createdAt: Date.now(),
        isPendingAcceptance: isPending,
        assignedByUid: auth.currentUser?.uid || "",
        assignedByName: currentUserName,
        assignedAt: ts,
        history: [{ timestamp: ts, progress: 0, type: 'create', daysPassed: passedDays, delayReason: '', remark: '追加子專案細項' }]
      });
    }

    if (newTasks.length === 0) {
      return alert("請至少為此子專案建立一個細項（請點擊「+ 追加子細項」並填寫名稱，或勾選「採購」）！");
    }

    // 🌟 優先從彈窗保存的隱藏欄位提取 ID，防呆防止全域變數被洗掉
    const targetProjId = document.getElementById("modal-subproject-target-proj-id")?.value || selectedProjectId;
    const proj = allProjectsData.find(p => p.id === targetProjId);
    
    if (!proj) return alert("找不到目前專案！請確認專案是否已被刪除或重新整理。");

    const updatedTasks = [...(proj.tasks || []), ...newTasks];
    updatedTasks.sort((a, b) => (a.start || "").localeCompare(b.start || ""));

    // 🌟 5. 自動將被指派人納入協作成員白名單
    let collabUids = Array.isArray(proj.collaboratorUids) ? [...proj.collaboratorUids] : [];
    if (isPending && !collabUids.includes(assigneeId)) {
      collabUids.push(assigneeId);
    }

    // 🌟 6. 只要指派給其他部門（跨部門），一律強制送交最高主管審批簽核！
    if (isCrossDept) {
      const history = proj.approvalHistory || [];
      history.push({
        step: `提出申請協作 (追加跨部門子專案: ${subProjName})`,
        operatorName: currentUserName,
        operatorUid: auth.currentUser?.uid || "",
        role: roleNames[currentUserData.role] || currentUserData.role,
        time: ts,
        remark: `在已建立專案中追加子專案【${subProjName}】，跨部門指派至【${targetDept} - ${assigneeName}】`,
        targetRole: '第一道關卡：待最高級主管審核指派'
      });

      // 將專案切回審查中，最高主管的通知與審核清單才會抓到它
      await updateDoc(doc(db, "projects", proj.id), {
        status: 'pending_approval',
        tasks: updatedTasks,
        collaboratorUids: collabUids,
        approvalConfig: {
          isNeedApproval: true,
          isApplyCollab: true,
          approvalDesc: `在專案【${proj.title}】中追加跨部門子專案【${subProjName}】(由 ${myDept} 的 ${currentUserName} 申請，指派至 ${targetDept} - ${assigneeName})`,
          currentStage: 'top_manager',
          currentAssigneeUid: "",
          approvalStatus: 'pending_collab_dispatch'
        },
        approvalHistory: history
      });

      // 發送 Email 通知最高主管
      sendNotificationEmail({
        targetRole: 'top_manager',
        projTitle: proj.title,
        type: '跨部門協作審核通知',
        reason: `同仁【${currentUserName}】在專案【${proj.title}】中追加了跨部門子專案【${subProjName}】並指派給【${targetDept} - ${assigneeName}】，請主管撥冗審查簽核。`,
        senderName: currentUserName
      });

      closeGeneralEditModal();
      alert(`🎉 偵測到跨部門子專案指派（${myDept} ➔ ${targetDept}）！\n已成功送交最高級主管進行協作簽核審查。`);
      setProjectFilter('pending_approval');
      return;
    }

    // 🌟 同部門內部指派：不需跨部門審核，直接發通知給被指派人員
    const history = proj.approvalHistory || [];
    history.push({
      step: isPending ? '📦 子專案指派' : '📦 建立子專案',
      operatorName: currentUserName,
      operatorUid: auth.currentUser?.uid || "",
      role: roleNames[currentUserData.role] || currentUserData.role,
      time: ts,
      remark: isPending 
        ? `指派子專案【${subProjName}】給【${assigneeName}】(共 ${newTasks.length} 個細項)`
        : `建立個人子專案【${subProjName}】(共 ${newTasks.length} 個細項)`
    });

    await updateDoc(doc(db, "projects", proj.id), {
      tasks: updatedTasks,
      collaboratorUids: collabUids,
      approvalHistory: history
    });

    if (isPending && assigneeId !== auth.currentUser?.uid) {
      sendNotificationEmail({
        targetUid: assigneeId,
        projTitle: proj.title,
        type: '子專案指派通知',
        reason: `同仁【${currentUserName}】指派了新子專案【${subProjName}】給您，請至系統待處理事項確認是否接收。`,
        senderName: currentUserName
      });
    }

    closeGeneralEditModal();

    if (assigneeId === auth.currentUser?.uid) {
      alert(`🎉 子專案【${subProjName}】新增成功！專案已正式移入您的【未完成】清單。`);
      setProjectFilter('ongoing');
      selectProject(proj.id); // 🌟 強制重新釘住該專案，不再跳回總覽
    } else {
      alert(`🎉 子專案【${subProjName}】已成功指派給【${assigneeName}】！已發送通知。`);
      selectProject(proj.id); // 🌟 指派他人後同樣維持在目前專案
      renderProjects();
    }

  } catch (err) {
    console.error("提交子專案失敗:", err);
    alert("⚠️ 新增子專案時發生錯誤: " + err.message);
  }
};

window.syncSubTasksDate = (startInput) => {
    const container = startInput.closest('.sub-tasks-container');
    if (!container || !startInput.value) return;
    
    const normalTasks = container.querySelectorAll('.normal-sub-task');
    normalTasks.forEach(task => {
        const startEl = task.querySelector('.sub-task-start');
        const endEl = task.querySelector('.sub-task-end');
        const daysEl = task.querySelector('.sub-task-days');
        
        startEl.value = startInput.value;
        if (daysEl && endEl) {
           let days = parseInt(daysEl.value) || 1;
           endEl.value = calculateEndDateByDays(startInput.value, days);
           endEl.min = startInput.value;
        }
    });
};
// ==========================================
// 🌟 專案指派通知系統 (UI生成與邏輯)
// ==========================================
window.initNotificationsUI = () => {
    const navUl = document.querySelector(".sidebar-menu") || document.querySelector("ul");
    if (navUl && !document.getElementById("nav-notifications")) {
        const li = document.createElement("li");
        li.className = "nav-item";
        li.id = "nav-notifications";
        li.innerHTML = `
          <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" style="flex-shrink:0;">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
            <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
          </svg>
          <span>系統通知</span>
          <span class="badge" id="notif-badge" style="display:none; background:var(--danger); color:white; border-radius:10px; padding:2px 6px; font-size:10px; margin-left:auto;">0</span>
        `;
        li.onclick = () => window.switchNav('tab-notifications', '系統通知', li);
        
        // 🌟 將「系統通知」移至分隔線下方、個人行事曆 (tab-calendar) 正上方
      const calendarNav = document.querySelector('li[onclick*="tab-calendar"]');
      if (calendarNav && calendarNav.parentNode) {
          calendarNav.parentNode.insertBefore(li, calendarNav);
      } else {
          navUl.appendChild(li);
      }
    }

    const samplePane = document.getElementById("tab-projects") || document.querySelector(".tab-pane");
    const mainContent = samplePane ? samplePane.parentNode : (document.querySelector(".main-content") || document.getElementById("app-section"));
    
    if (mainContent && !document.getElementById("tab-notifications")) {
        const tab = document.createElement("div");
        tab.className = "tab-pane";
        tab.id = "tab-notifications";
        tab.style.display = "none";
        tab.innerHTML = `
            <div style="display: flex; flex-direction: column; gap: 16px;">
                
                <!-- 上半部：放寬高度至 390px，可完整顯示約 6 筆資料再出現捲軸 -->
                <div class="panel" style="margin-bottom: 0;">
                    <div class="panel-head">
                        <span>🔔 待處理與待審核事項 (指派回覆 / 專案開案 / 暫停恢復與協作審核)</span>
                    </div>
                    <div class="table-responsive" style="max-height: 390px; overflow-y: auto;">
                        <table style="width:100%;">
                            <thead style="position: sticky; top: 0; background: #f8fafc; z-index: 2;">
                                <tr>
                                    <th style="width:15%">專案名稱</th>
                                    <th style="width:18%">通知訊息</th>
                                    <th style="width:9%">發布/申請人</th>
                                    <th style="width:10%">事項類型</th>
                                    <th style="width:11%">時間</th>
                                    <th style="width:25%">說明 / 原因</th>
                                    <th style="width:12%; text-align:center;">操作</th>
                                </tr>
                            </thead>
                            <tbody id="notif-list-tbody"></tbody>
                        </table>
                    </div>
                </div>

                <!-- 下半部：移除原本多餘的 margin-top: 100px，緊接在上方區塊之下 -->
                <div style="margin-top: 8px; border-top: 1px dashed var(--border); padding-top: 16px;">
                    <div class="panel" style="background: #fafafa; border: 1px solid var(--border-light);">
                        <div class="panel-head" style="color: #64748b; font-size: 14px;">
                            <span>📜 系統通知與歷史審核紀錄 (包含開案/暫停/恢復/指派所有紀錄)</span>
                        </div>
                        <div class="table-responsive" style="max-height: 260px; overflow-y: auto;">
                            <table style="width:100%;">
                                <thead style="position: sticky; top: 0; background: #f1f5f9; z-index: 2;">
                                    <tr>
                                        <th style="width:15%">時間</th>
                                        <th style="width:18%">專案名稱</th>
                                        <th style="width:18%">項目 / 事項名稱</th>
                                        <th style="width:14%">執行動作 / 結果</th>
                                        <th style="width:13%">相關人員</th>
                                        <th style="width:16%">備註 / 說明</th>
                                        <th style="width:6%; text-align:center;">操作</th>
                                    </tr>
                                </thead>
                                <tbody id="notif-history-tbody"></tbody>
                            </table>
                        </div>
                    </div>
                </div>

            </div>
        `;
        mainContent.appendChild(tab);
    }
};

window.switchNotifSubTab = (type) => {
    const btnNotifs = document.getElementById("tab-btn-sub-notifs");
    const btnApprovals = document.getElementById("tab-btn-sub-approvals");
    const panelNotifs = document.getElementById("sub-panel-notifs");
    const panelApprovals = document.getElementById("sub-panel-approvals");

    if (type === 'notifs') {
        panelNotifs.style.display = 'block';
        panelApprovals.style.display = 'none';

        btnNotifs.style.background = 'var(--primary)';
        btnNotifs.style.color = '#fff';
        btnNotifs.style.borderColor = 'var(--primary)';

        btnApprovals.style.background = 'var(--surface)';
        btnApprovals.style.color = 'var(--text-muted)';
        btnApprovals.style.borderColor = 'var(--border)';
    } else {
        panelNotifs.style.display = 'none';
        panelApprovals.style.display = 'block';

        btnApprovals.style.background = 'var(--primary)';
        btnApprovals.style.color = '#fff';
        btnApprovals.style.borderColor = 'var(--primary)';

        btnNotifs.style.background = 'var(--surface)';
        btnNotifs.style.color = 'var(--text-muted)';
        btnNotifs.style.borderColor = 'var(--border)';

        if (window.renderApprovals) window.renderApprovals();
    }
};

window.renderNotifications = () => {
    const tbody = document.getElementById("notif-list-tbody");
    const historyTbody = document.getElementById("notif-history-tbody");
    const badge = document.getElementById("notif-badge");
    
    if (!tbody || !auth.currentUser) return;
    
    tbody.innerHTML = "";
    if (historyTbody) historyTbody.innerHTML = "";

    let totalPendingCount = 0;
    const myUid = auth.currentUser.uid;
    const groupMap = new Map();
    const systemNotifs = [];
    const allHistoryList = [];

    const isTopOrAdmin = (currentUserData.role === 'admin' || currentUserData.role === 'top_manager');
    const isSeniorManager = (currentUserData.role === 'senior_manager');
    const isDeptManager = (currentUserData.role === 'manager' || currentUserData.role === 'assistant_manager');
    const canApproveAny = isTopOrAdmin || isSeniorManager || isDeptManager;

    // ==========================================
    // 1. 收集個人指派與操作歷史
    // ==========================================
    allProjectsData.forEach(p => {
        (p.tasks || []).forEach((t, tIdx) => {
            const isSystemNotif = t.name && t.name.includes("[系統通知]");

            // 🌟 抓取所有指派給自己、且尚未同意的子專案（不論專案是審核中或 active）
            const isProjectInApproval = (p.status === 'pending_approval' || p.status === 'rejected');

            if (t.assigneeId === myUid && t.isPendingAcceptance === true && !isSystemNotif && !isProjectInApproval) {
                const key = `${p.id}_${t.parentSubProject || t.name}`;
                if (!groupMap.has(key)) {
                    groupMap.set(key, {
                        projId: p.id,
                        projTitle: p.title,
                        ownerId: p.ownerId,
                        ownerName: p.ownerName,
                        subProjName: t.parentSubProject || t.name,
                        assignedByName: t.assignedByName || '未知',
                        assignedAt: t.assignedAt || '-'
                    });
                }
            }
            
            // 系統知悉通知 (過濾掉協作指派，由專案主層級統一顯示)
            if (t.assigneeId === myUid && isSystemNotif && t.isSystemNotifUnread !== false) {
                // 🌟 在這裡加入判斷：過濾掉「有新的子專案」或「專案指派確認」，只保留上方的同意/拒絕
                if (t.name.includes("您已被指派協作專案") || 
                    t.name.includes("收到來自") || 
                    t.name.includes("有新的子專案") || 
                    t.parentSubProject === "專案指派確認") {
                    return;
                }
                systemNotifs.push({
                    projId: p.id,
                    taskIndex: tIdx,
                    projTitle: p.title,
                    ownerId: p.ownerId,
                    ownerName: p.ownerName,
                    status: p.status,
                    msg: t.name.replace("[系統通知] ", ""),
                    assignedByName: t.assignedByName || '主管',
                    assignedAt: t.assignedAt || '-'
                });
            }

            // 個人操作歷史
            if (t.assigneeId === myUid && t.history && t.history.length > 0) {
                if (t.isPendingAcceptance === false || isSystemNotif) {
                    t.history.forEach(h => {
                        allHistoryList.push({
                            time: h.timestamp || t.assignedAt || '-',
                            sortTime: new Date((h.timestamp || '').replace(/-/g, '/')).getTime() || 0,
                            projTitle: p.title,
                            itemName: t.name,
                            action: h.remark || (isSystemNotif ? '✔️ 確認知悉' : '已處理'),
                            person: t.assignedByName || '系統主管',
                            note: h.delayReason ? `Delay: ${h.delayReason}` : (h.remark || '-'),
                            canDelete: false
                        });
                    });
                }
            }
        });

        // 專案操作歷史 (auditLogs)
        if (p.auditLogs && p.auditLogs.length > 0) {
            if (canApproveAny || p.ownerId === myUid) {
                p.auditLogs.forEach(log => {
                    allHistoryList.push({
                        time: log.time || '-',
                        sortTime: new Date((log.time || '').replace(/-/g, '/')).getTime() || 0,
                        projTitle: p.title,
                        itemName: '🛑 專案暫停/恢復審核',
                        action: log.action || '審核操作',
                        person: `${log.manager || '主管'} (申請人: ${log.reqBy || '-'})`,
                        note: log.reqReason || '-',
                        canDelete: isTopOrAdmin,
                        projId: p.id,
                        rawLog: log
                    });
                });
            }
        }

        // 專案開案簽核與協作歷史 (approvalHistory)
        if (p.approvalHistory && p.approvalHistory.length > 0) {
            const isCollaborator = (p.collaboratorUids || []).includes(myUid);
            const hasTask = (p.tasks || []).some(t => t.assigneeId === myUid);

            if (canApproveAny || p.ownerId === myUid || isCollaborator || hasTask) {
                p.approvalHistory.forEach(h => {
                    allHistoryList.push({
                        time: h.time || '-',
                        sortTime: new Date((h.time || '').replace(/-/g, '/')).getTime() || 0,
                        projTitle: p.title,
                        itemName: h.step.includes('子專案') ? '📦 子專案指派' : '📝 專案簽核/協作',
                        action: h.step || '簽核進程',
                        person: h.operatorName || '人員', // 🌟 只保留操作人員姓名
                        note: h.remark || '-',
                        canDelete: false
                    });
                });
            }
        }
    });
    
    // ==========================================
    // 2. 渲染個人子專案指派
    // ==========================================
    groupMap.forEach(group => {
        totalPendingCount++;
        const tr = document.createElement("tr");
        tr.style.borderBottom = "1px solid #f1f5f9";
        tr.style.backgroundColor = "#fffbf0"; // 淺黃底提示待處理
        tr.innerHTML = `
            <td style="padding: 12px 8px;">
                <span style="color:var(--primary); font-weight:bold; cursor:pointer; text-decoration:underline;" 
                      onclick="window.viewProjectFromNotif('${group.ownerId}', '${group.ownerName || '人員'}', '${group.projId}', 'active')" 
                      title="點擊前往查看專案細項">
                    ${group.projTitle}
                </span>
            </td>
            <td style="padding: 12px 8px; color:var(--primary); font-weight:600;">
                📦 您被指派了新子專案【${group.subProjName}】，請確認是否同意接收
            </td>
            <td style="padding: 12px 8px;"><span class="pill" style="background:#eff6ff; color:#1e40af;">${group.assignedByName}</span></td>
            <td style="padding: 12px 8px;"><span class="pill" style="background:#e0e7ff; color:#3730a3; font-weight:bold;">子專案指派</span></td>
            <td style="padding: 12px 8px;"><span style="font-size:12px; color:var(--text-muted);">${group.assignedAt}</span></td>
            <td style="padding: 12px 8px; color:var(--text-muted); font-size:12px;">待確認接收 (同意後納入未完成)</td>
            <td style="padding: 12px 8px; text-align:center; white-space:nowrap;">
                <button class="action-btn" style="background:#10b981; color:#fff; border:none; margin-right:4px; padding:4px 10px; font-weight:bold;" onclick="acceptSubProjectAssignment('${group.projId}', '${group.subProjName}')">同意</button>
                <button class="action-btn danger" style="padding:4px 10px; font-weight:bold;" onclick="rejectSubProjectAssignment('${group.projId}', '${group.subProjName}')">拒絕</button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    // ==========================================
    // 3. 渲染個人系統通知
    // ==========================================
    systemNotifs.forEach(notif => {
        totalPendingCount++;
        const tr = document.createElement("tr");
        tr.style.borderBottom = "1px solid #f1f5f9";
        tr.style.background = "#fef2f2";
        tr.innerHTML = `
            <td style="padding: 12px 8px;">
                <span style="color:var(--danger); font-weight:bold; cursor:pointer; text-decoration:underline;" 
                      onclick="window.viewProjectFromNotif('${notif.ownerId}', '${notif.ownerName || '人員'}', '${notif.projId}', 'active')" 
                      title="點擊前往查看專案細項">
                    ${notif.projTitle}
                </span>
            </td>
            <td style="padding: 12px 8px; color:var(--danger); font-weight:600;">🚨 ${notif.msg}</td>
            <td style="padding: 12px 8px;"><span class="pill" style="background:#fee2e2; color:#b91c1c;">${notif.assignedByName}</span></td>
            <td style="padding: 12px 8px;"><span class="pill" style="background:#fecaca; color:#991b1b;">系統通知</span></td>
            <td style="padding: 12px 8px;"><span style="font-size:12px; color:var(--text-muted);">${notif.assignedAt}</span></td>
            <td style="padding: 12px 8px; color:var(--text-muted);">請確認知悉</td>
            <td style="padding: 12px 8px; text-align:center;">
                <button class="action-btn" style="background:var(--danger); color:#fff; border:none; padding:4px 8px;" onclick="dismissSystemNotif('${notif.projId}', ${notif.taskIndex})">我知道了</button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    // ==========================================
    // 4. 🌟 主管審核與協作指派（核心修復：精確比對責任人）
    // ==========================================
    const pendingApprovals = allProjectsData.filter(p => {
      // 暫停與恢復申請：最高主管與管理員負責
      if (p.status === 'pause_requested' || p.status === 'resume_requested') {
        return isTopOrAdmin;
      }
      
      // 專案開案簽核與協作申請 (不放開案者自己的退回案件)
      if (p.status === 'pending_approval') {
        const cfg = p.approvalConfig || {};
        if (cfg.currentAssigneeUid) {
          return cfg.currentAssigneeUid === myUid;
        }
        if (isTopOrAdmin && (cfg.currentStage === 'top_manager' || !cfg.currentStage)) {
          return true;
        }
      }
      return false;
    });

    totalPendingCount += pendingApprovals.length;

    pendingApprovals.forEach(p => {
      const isPauseResume = (p.status === 'pause_requested' || p.status === 'resume_requested');
      const isPendingApproval = (p.status === 'pending_approval');
      const isRejected = (p.status === 'rejected' || p.approvalConfig?.approvalStatus === 'rejected');
      const cfg = p.approvalConfig || {};

      let noticeMsg = '';
      let reqBy = p.ownerName || '未知';
      let reqAt = '-';
      let typeLabel = '';
      let reqReason = '';
      let actionButtons = '';

      // 🌟 1. 被退回專案的卡片顯示與重新送審按鈕
      if (isRejected && p.ownerId === myUid) {
        noticeMsg = `<span style="color:var(--danger); font-weight:bold;">❌ 專案已被退回，請修改後重新送審</span>`;
        typeLabel = '<span class="pill pill-danger">專案被退回</span>';
        reqBy = p.approvalHistory?.slice(-1)[0]?.operatorName || '主管';
        reqReason = p.approvalConfig?.rejectReason || p.approvalHistory?.slice(-1)[0]?.remark || '無備註原因';
        reqAt = p.approvalHistory?.slice(-1)[0]?.time || '-';
        actionButtons = `<button class="action-btn" style="background:#4f46e5; color:#fff; border:none; padding:4px 10px; font-size:12px; width:auto;" onclick="openResubmitModal('${p.id}')">🔄 重新送審</button>`;
      } 
      // 🌟 2. 暫停與恢復申請
      else if (isPauseResume) {
        let isResume = (p.status === 'resume_requested');
        noticeMsg = isResume ? '⏳ 專案恢復執行審核' : '⏸️ 專案暫停申請審核';
        typeLabel = isResume ? '<span class="pill" style="background:#dcfce7; color:#166534;">專案恢復申請</span>' : '<span class="pill" style="background:#fee2e2; color:#991b1b;">專案暫停申請</span>';
        reqReason = isResume ? '預計恢復執行' : (p.pauseReason || '');
        reqBy = isResume ? p.resumeRequestedBy : p.pauseRequestedBy;
        reqAt = isResume ? p.resumeRequestedAt : p.pauseRequestedAt;

        actionButtons = `
          <button class="btn-primary" style="background:var(--danger); border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="approvePause('${p.id}')">同意</button>
          <button class="action-btn" style="padding:4px 8px; font-size:12px; width:auto;" onclick="rejectPause('${p.id}')">退回</button>
        `;
      } 
      // 🌟 3. 專案簽核中
      else if (isPendingApproval) {
        if (cfg.isApplyCollab) {
          // 🌟 若目前登入者就是被指定的負責人，明確顯示指派確認文案
          if (cfg.currentAssigneeUid === myUid) {
            noticeMsg = `<span style="color:var(--primary); font-weight:600;">📦 您已被指派了協作專案【${p.title}】，請確認是否同意承接</span>`;
          } else if (currentUserData.role === 'staff') {
            noticeMsg = `<span style="color:var(--danger); font-weight:600;">🚨 您已被指派協作專案，請確認接收。</span>`;
          } else {
            noticeMsg = `<span style="color:var(--danger); font-weight:600;">🚨 申請協作專案作業，請主管確認後簽核。</span>`;
          }
          typeLabel = '<span class="pill" style="background:#dbeafe; color:#1e40af; font-weight:bold;">👑 協作指派審核</span>';
        } else {
          noticeMsg = `<span style="color:#d97706; font-weight:600;">👑 專案開案簽核申請</span>`;
          typeLabel = '<span class="pill" style="background:#fef3c7; color:#92400e; font-weight:bold;">👑 專案開案簽核</span>';
        }

        reqBy = p.ownerName || '未知';

        // 🌟 動態統計該專案目前有多少位「待確認接收」的子專案負責人與子專案名稱
        const pendingAssignees = new Set();
        const pendingSubProjects = new Set();
        (p.tasks || []).forEach(t => {
            if (t.isSubProjectTask && t.isPendingAcceptance && t.assigneeName && t.assigneeId !== p.ownerId) {
                pendingAssignees.add(t.assigneeName);
                if (t.parentSubProject) pendingSubProjects.add(t.parentSubProject);
            }
        });
        const isMultiAssign = pendingSubProjects.size > 1;

        // 🌟 動態修正顯示的說明，並將「子專案名稱」與「指派人員」標示為藍色
        if (cfg.isApplyCollab && pendingSubProjects.size > 0) {
            const subProjStr = `<span style="color:#2563eb; font-weight:600;">${Array.from(pendingSubProjects).join('、')}</span>`;
            const assigneesStr = `<span style="color:#2563eb; font-weight:600;">${Array.from(pendingAssignees).join('、')}</span>`;
            if (isMultiAssign) {
                reqReason = `包含 ${pendingSubProjects.size} 個跨部門子專案 (${subProjStr})，分別指派至：${assigneesStr}，待主管審核核准。`;
            } else {
                reqReason = `跨部門子專案【${subProjStr}】指派至：${assigneesStr}，待主管審核核准。`;
            }
        } else {
            reqReason = cfg.approvalDesc || (p.approvalHistory && p.approvalHistory[0]?.remark) || p.title || '無說明';
        }
        
        if (p.createdAt?.toDate) {
          reqAt = p.createdAt.toDate().toLocaleString('zh-TW', { hour12: false });
        } else {
          reqAt = p.approvalHistory && p.approvalHistory[0]?.time ? p.approvalHistory[0].time : '-';
        }

        if (cfg.isApplyCollab) {
          // 🌟 分流判斷：若目前登入者是被指定的執行人（本人），按鈕改為「同意 / 拒絕」
          if (cfg.currentAssigneeUid === myUid) {
            // 抓出屬於該同仁的子專案名稱
            const mySubTask = (p.tasks || []).find(t => t.assigneeId === myUid && t.isSubProjectTask);
            const subName = mySubTask ? mySubTask.parentSubProject : (p.title || '');

            actionButtons = `
              <button class="action-btn" style="background:#10b981; color:#fff; border:none; padding:4px 10px; font-size:12px; width:auto; margin-right:4px; font-weight:bold;" onclick="acceptSubProjectAssignment('${p.id}', '${subName}')">同意</button>
              <button class="action-btn danger" style="padding:4px 10px; font-size:12px; width:auto; font-weight:bold;" onclick="rejectSubProjectAssignment('${p.id}', '${subName}')">拒絕</button>
            `;
          } else {
            // 🌟 若是審核的主管，顯示「同意 / 承接 / 退回 / 指派」
            const dispatchBtn = (currentUserData.role !== 'staff') 
              ? `<button class="action-btn" style="background:#3b82f6; color:#fff; border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="openDispatchModal('${p.id}')">指派</button>` 
              : '';

            const approveBtnText = isMultiAssign ? "全部同意" : "同意指派";

            actionButtons = `
              ${dispatchBtn}
              <button class="action-btn" style="background:transparent; color:#059669; border:1px solid #059669; padding:4px 8px; font-size:12px; width:auto; margin-right:4px; font-weight:bold;" onclick="approveProjectApproval('${p.id}')">${approveBtnText}</button>
              <button class="action-btn" style="background:#10b981; color:#fff; border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="selfAcceptCollabProject('${p.id}')">承接</button>
              <button class="action-btn danger" style="padding:4px 8px; font-size:12px; width:auto;" onclick="rejectProjectApproval('${p.id}')">退回</button>
            `;
          }
        } else {
          actionButtons = `
            <button class="action-btn" style="background:#10b981; color:#fff; border:none; padding:4px 8px; font-size:12px; width:auto; margin-right:4px;" onclick="approveProjectApproval('${p.id}')">同意</button>
            <button class="action-btn danger" style="padding:4px 8px; font-size:12px; width:auto;" onclick="rejectProjectApproval('${p.id}')">退回</button>
          `;
        }
      }
      // 產生表格行 (tr) 保持原樣
      const tr = document.createElement("tr");
      tr.style.borderBottom = "1px solid #f1f5f9";
      tr.style.backgroundColor = isRejected ? "#fff5f5" : "#fffbfb";
      tr.innerHTML = `
        <td style="padding: 12px 8px;">
            <span style="color:var(--primary); font-weight:bold; cursor:pointer; text-decoration:underline;" 
                  onclick="window.viewProjectFromNotif('${p.ownerId}', '${p.ownerName || '人員'}', '${p.id}', '${p.status}')" 
                  title="點擊前往查看專案細項">
                ${p.title}
            </span>
        </td>
        <td style="padding: 12px 8px;">${noticeMsg}</td>
        <td style="padding: 12px 8px;"><span class="pill" style="background:#eff6ff; color:#1e40af;">${reqBy}</span></td>
        <td style="padding: 12px 8px;">${typeLabel}</td>
        <td style="padding: 12px 8px;"><span style="font-size:12px; color:var(--text-muted);">${reqAt}</span></td>
        <td style="padding: 12px 8px; word-break: break-all; color: var(--text-muted);">${reqReason}</td>
        <td style="padding: 12px 8px; text-align: center; white-space: nowrap;">
          ${actionButtons}
        </td>
      `;
      tbody.appendChild(tr);
    });

    // 若無待處理事項
    if (totalPendingCount === 0 && tbody.children.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:30px;">🎉 目前沒有任何待處理或待審核的事項。</td></tr>`;
    }

    // 更新紅點
    if (badge) {
        badge.innerText = totalPendingCount;
        badge.style.display = totalPendingCount > 0 ? "inline-block" : "none";
    }

    // 渲染歷史紀錄清單
    allHistoryList.sort((a, b) => b.sortTime - a.sortTime);
    if (historyTbody) {
        if (allHistoryList.length === 0) {
            historyTbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:30px;">尚無歷史紀錄。</td></tr>`;
        } else {
            allHistoryList.forEach(h => {
                let actionStyle = 'color:var(--text-muted);';
                if (h.action.includes('同意') || h.action.includes('承接')) actionStyle = 'color:var(--success); font-weight:bold;';
                else if (h.action.includes('退回') || h.action.includes('拒絕') || h.action.includes('暫停')) actionStyle = 'color:var(--danger); font-weight:bold;';
                else if (h.action.includes('指派') || h.action.includes('送出')) actionStyle = 'color:var(--primary); font-weight:bold;';

                let delBtn = h.canDelete 
                  ? `<button class="action-btn danger" style="padding: 2px 6px; font-size: 11px;" onclick="deleteAuditLog('${h.projId}', '${h.rawLog.time}', '${h.rawLog.action}')">刪除</button>` 
                  : '-';

                const tr = document.createElement("tr");
                tr.style.borderBottom = "1px solid #f1f5f9";
                tr.innerHTML = `
                    <td style="padding: 10px 8px;"><span style="font-size:12px; color:#475569;">${h.time}</span></td>
                    <td style="padding: 10px 8px; font-weight:bold; color:var(--primary);">${h.projTitle}</td>
                    <td style="padding: 10px 8px;">${h.itemName}</td>
                    <td style="padding: 10px 8px;"><span style="${actionStyle}">${h.action}</span></td>
                    <td style="padding: 10px 8px;"><span class="pill" style="background:#f1f5f9; color:#334155;">${h.person}</span></td>
                    <td style="padding: 10px 8px; word-break:break-all; color:var(--text-muted); font-size:12px;">${h.note}</td>
                    <td style="padding: 10px 8px; text-align: center;">${delBtn}</td>
                `;
                historyTbody.appendChild(tr);
            });
        }
    }
};
// 🌟 點擊「我知道了」把未讀狀態消除
window.dismissSystemNotif = async (projId, taskIndex) => {
    const proj = allProjectsData.find(p => p.id === projId);
    if (!proj || !proj.tasks[taskIndex]) return;

    const tasks = [...proj.tasks];
    const targetTask = tasks[taskIndex];
    const ts = new Date().toLocaleString('zh-TW', { hour12: false });

    targetTask.isSystemNotifUnread = false;

    // 🌟 補入確認紀錄，確保歷史清單完整顯示
    if (!targetTask.history) targetTask.history = [];
    targetTask.history.push({
        timestamp: ts,
        progress: 100,
        type: 'update',
        daysPassed: 0,
        delayReason: '',
        remark: '✔️ 已確認知悉'
    });

    await updateDoc(doc(db, "projects", projId), { tasks });
};

// 🌟 徹底修復：同意子專案指派 (自動解除審核狀態並納入未完成)
window.acceptSubProjectAssignment = async (projId, subProjName) => {
    const p = allProjectsData.find(x => x.id === projId);
    if (!p) return alert("找不到該專案！");

    const tasks = [...(p.tasks || [])];
    const ts = new Date().toLocaleString('zh-TW', { hour12: false });
    const myName = currentUserData.name || auth.currentUser.email.split('@')[0];
    const myUid = auth.currentUser.uid;
    
    // 1. 解除屬於該同仁的子專案鎖定
    tasks.forEach(t => {
        // 比對子專案名稱，或者比對該同仁名下待接收的任務
        const isMatchSub = !subProjName || t.parentSubProject === subProjName || t.name.includes(`[${subProjName}]`);
        if (t.isSubProjectTask && isMatchSub && (t.assigneeId === myUid || t.isPendingAcceptance)) {
            t.assigneeId = myUid;
            t.assigneeName = myName;
            t.isPendingAcceptance = false; // 🌟 解除鎖定
            if (!t.history) t.history = [];
            t.history.push({
                timestamp: ts,
                progress: t.progress || 0,
                type: 'update',
                daysPassed: 0,
                delayReason: '',
                remark: '✅ 已同意接收指派'
            });
        }
    });

    // 2. 將該同仁加入專案成員白名單
    let collabUids = Array.isArray(p.collaboratorUids) ? [...p.collaboratorUids] : [];
    if (!collabUids.includes(myUid)) {
      collabUids.push(myUid);
    }

    // 3. 寫入專案簽核歷程
    const history = p.approvalHistory || [];
    history.push({
      step: '✅ 同意接收指派',
      operatorName: myName,
      operatorUid: myUid,
      role: roleNames[currentUserData.role] || currentUserData.role,
      time: ts,
      remark: `同意接收子專案【${subProjName || '指定任務'}】`
    });

    // 🌟 4. 關鍵修復：將專案狀態強制切為 active，並清空 currentAssigneeUid！
    // 這樣通知清單才會正式消除此筆審核，未完成專案才會即刻抓到它！
    await updateDoc(doc(db, "projects", projId), { 
      status: 'active', // 👈 專案正式生效！
      tasks: tasks, 
      collaboratorUids: collabUids, 
      approvalHistory: history,
      "approvalConfig.approvalStatus": 'approved',
      "approvalConfig.currentAssigneeUid": "" // 👈 清空指派人，通知立即消失
    });
    
    alert(`🎉 已成功同意子專案【${subProjName || '指定任務'}】！專案已正式加入您的【未完成】清單。`);
    
    // 切換至未完成檢視並鎖定該專案
    setProjectFilter('ongoing');
    selectProject(projId);
    if (window.renderNotifications) window.renderNotifications();
};

// 🌟 徹底修復：拒絕子專案指派 (退回開案者，專案退回通知消除)
window.rejectSubProjectAssignment = async (projId, subProjName) => {
    const reason = prompt(`請輸入拒絕子專案 [${subProjName || ''}] 的原因 (必填)：`, "");
    if (reason === null) return; 
    if (!reason.trim()) return alert("⚠️ 拒絕指派必須填寫具體原因！");

    const p = allProjectsData.find(x => x.id === projId);
    if (!p) return alert("找不到該專案！");
    
    const tasks = [...(p.tasks || [])];
    const ts = new Date().toLocaleString('zh-TW', { hour12: false });
    const myName = currentUserData.name || auth.currentUser.email.split('@')[0];
    
    let targetAssignerId = p.ownerId;
    let targetAssignerName = p.ownerName;

    tasks.forEach(t => {
        const isMatchSub = !subProjName || t.parentSubProject === subProjName || t.name.includes(`[${subProjName}]`);
        if (t.isSubProjectTask && isMatchSub) {
            targetAssignerId = t.assignedByUid || p.ownerId;
            targetAssignerName = t.assignedByName || p.ownerName;
            
            t.isPendingAcceptance = false;
            t.assigneeId = targetAssignerId;
            t.assigneeName = targetAssignerName;
            
            if (!t.history) t.history = [];
            t.history.push({
                timestamp: ts,
                progress: t.progress || 0, 
                type: 'update', 
                daysPassed: 0, 
                delayReason: '',
                remark: `❌ 拒絕指派 (原因: ${reason.trim()})`
            });
        }
    });

    const history = p.approvalHistory || [];
    history.push({
      step: '❌ 拒絕子專案指派',
      operatorName: myName,
      operatorUid: auth.currentUser.uid,
      role: roleNames[currentUserData.role] || currentUserData.role,
      time: ts,
      remark: `拒絕子專案【${subProjName || ''}】(原因: ${reason.trim()})`
    });

    // 🌟 將專案狀態標記為 rejected 或 active (交回給開案者)，並清空 currentAssigneeUid
    await updateDoc(doc(db, "projects", projId), { 
      status: 'active', // 回復正常狀態由開案者處理
      tasks: tasks, 
      approvalHistory: history,
      "approvalConfig.approvalStatus": 'rejected',
      "approvalConfig.currentAssigneeUid": "" // 👈 清空指派人，通知立即消失
    });

    sendNotificationEmail({
      targetUid: targetAssignerId,
      projTitle: p.title,
      type: '子專案指派退回通知',
      reason: `同仁【${myName}】拒絕了子專案【${subProjName}】的指派。退回原因：${reason.trim()}`,
      senderName: myName
    });
  
    alert(`已拒絕子專案【${subProjName}】！細項已退回給開案者。`);
    renderProjects();
    if (window.renderNotifications) window.renderNotifications();
};

// 🌟 增強版：具備錯誤重試與防重複監聽機制
let projectsUnsubscribe = null;
function loadProjects() {
  if (projectsUnsubscribe) projectsUnsubscribe(); // 清除舊監聽，避免重複綁定

  projectsUnsubscribe = onSnapshot(
    query(collection(db, "projects")), 
    (snapshot) => {
      allProjectsData = []; 
      snapshot.forEach(docSnap => allProjectsData.push({ id: docSnap.id, ...docSnap.data() })); 
      
      // 🌟 改用防抖排程器，避免手機端連續重複重繪而卡死
      if (typeof window.triggerProjectsUpdate === 'function') {
        window.triggerProjectsUpdate();
      } else {
        renderProjects();
        if (typeof window.renderNotifications === 'function') window.renderNotifications();
      }

      refreshAllWeeklyProjSelects();
      // 👈 原本這裡還有一行 if (window.renderNotifications)... 已經被我們整合進上面的 triggerProjectsUpdate 裡了，所以正式移除避免打架！
    },
    (error) => {
      console.warn("手機端初次載入延遲，1.5 秒後自動重試...", error);
      setTimeout(loadProjects, 1500); 
    }
  ); 
}

// 🌟 開啟編輯子專案彈窗：
// - 最高主管 / 管理員：永遠可修改指派人員
// - 開案者本人：在「審核中(最高主管尚未簽核)」或「已退回」時皆可修改；只有在「審核通過後」才鎖定
window.openEditSubProjectModal = (projId, subProjName) => {
    const proj = allProjectsData.find(p => p.id === projId);
    if (!proj) return;
    
    const subTasks = (proj.tasks || []).filter(t => t.isSubProjectTask && t.parentSubProject === subProjName);
    const sampleTask = subTasks[0];
    const currentAssigneeId = sampleTask ? sampleTask.assigneeId : "";

    let assigneeOptions = getSubProjectAssigneeOptions(currentAssigneeId);

    const isAdminOrTop = (currentUserData.role === 'admin' || currentUserData.role === 'top_manager');
    const isRejected = (proj.status === 'rejected' || proj.approvalConfig?.approvalStatus === 'rejected');
    const isPendingApproval = (proj.status === 'pending_approval');

    // 判斷是否為「審核通過後」：專案已處於 active，且非審核中、非已退回
    // （同時相容：若專案本身是 active，但這組子專案是剛剛追加尚未送審、或已核准生效，只要 proj.status === 'active' 即視為已通過/生效階段）
    const isApprovedState = (proj.status === 'active') && !isPendingApproval && !isRejected;

    // 只有「非最高主管/管理員」且「審核通過後 (active)」才鎖定
    const shouldLockAssignee = !isAdminOrTop && isApprovedState;

    let lockHint = '';
    if (isAdminOrTop) {
      lockHint = `<div style="font-size:12px; color:#2563eb; margin-top:6px; font-weight:bold;">👑 最高級主管 / 管理員權限：可直接變更指派人員，儲存後將立即生效並顯示於該人員專案中。</div>`;
    } else if (shouldLockAssignee) {
      lockHint = `<div style="font-size:12px; color:var(--danger); margin-top:6px; font-weight:bold;">🔒 專案已審核通過生效，指派人員已鎖定禁止變更。</div>`;
    } else if (isRejected) {
      lockHint = `<div style="font-size:12px; color:#d97706; margin-top:6px; font-weight:bold;">🔄 專案目前為「已退回」狀態，您可自由修改指派人員後重新送審。</div>`;
    } else {
      lockHint = `<div style="font-size:12px; color:#16a34a; margin-top:6px; font-weight:bold;">🔓 最高主管尚未簽核，您仍可自由調整指派人員。</div>`;
    }

    currentEditData = { 
      type: 'subproject_edit', 
      projId, 
      oldSubProjName: subProjName,
      isAssigneeLocked: shouldLockAssignee,
      isDirectBossAssign: isAdminOrTop
    };

    document.getElementById("general-edit-title").innerText = `編輯子專案：${subProjName}`;
    const form = document.getElementById("general-edit-form");
    form.innerHTML = `
        <div class="form-group">
            <label class="form-label">子專案名稱</label>
            <input type="text" id="edit-subproj-name" class="input-control" value="${subProjName}">
        </div>
        <div class="form-group">
            <label class="form-label">指派人員</label>
            <select id="edit-subproj-assignee" class="input-control" ${shouldLockAssignee ? 'disabled style="background:#f1f5f9; cursor:not-allowed;"' : 'style="background:#fff; cursor:pointer;"'}>
                ${assigneeOptions}
            </select>
            ${lockHint}
        </div>
    `;

    const modal = document.getElementById("general-edit-modal");
    const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
      b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
    );
    const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
    if (defaultFooter) defaultFooter.style.display = "";

    modal.classList.add("active");
};

// 🌟 一鍵刪除整組子專案 (若正處於最高主管簽核中且無其他待審項目，自動取消簽核並回到未完成專案)
window.deleteEntireSubProject = async (projId, subProjName) => {
  if (!confirm(`確定要刪除整個子專案【${subProjName}】嗎？\n底下所有的任務細項將會被全部清除！`)) return;

  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const myName = currentUserData.name || auth.currentUser?.email?.split('@')[0] || "人員";
  const myDept = currentUserData.dept || "設計部";
  const ts = new Date().toLocaleString('zh-TW', { hour12: false });

  // 1. 過濾掉該子專案的所有細項
  const remainingTasks = (proj.tasks || []).filter(t => 
    t.parentSubProject !== subProjName && 
    !(t.name && t.name.includes(`[${subProjName}]`))
  );

  const updatePayload = { tasks: remainingTasks };
  let didCancelApproval = false;

  // 2. 🌟 檢查目前專案是否卡在「簽核中 (pending_approval)」
  if (proj.status === 'pending_approval') {
    // 檢查剩餘任務中，是否還有其他「待確認接收 (isPendingAcceptance)」的跨部門子專案
    const stillHasPendingCrossDept = remainingTasks.some(t => {
      if (!t.isSubProjectTask || !t.isPendingAcceptance) return false;
      if (!t.assigneeId || t.assigneeId === proj.ownerId) return false;
      const u = allUsersList.find(x => x.uid === t.assigneeId);
      const uDept = u ? (u.dept || "設計部") : myDept;
      return uDept !== myDept;
    });

    // 若已無其他待審跨部門子專案，且專案本身不是「純開案簽核（無跨部門協作）」
    const isPureOpenApproval = (proj.approvalConfig?.isNeedApproval === true && proj.approvalConfig?.isApplyCollab !== true);

    if (!stillHasPendingCrossDept && !isPureOpenApproval) {
      didCancelApproval = true;
      updatePayload.status = 'active';
      updatePayload.approvalConfig = {
        isNeedApproval: false,
        isApplyCollab: false,
        approvalDesc: '',
        currentStage: 'done',
        currentAssigneeUid: '',
        approvalStatus: 'none'
      };

      const history = Array.isArray(proj.approvalHistory) ? [...proj.approvalHistory] : [];
      history.push({
        step: '↩️ 刪除子專案並取消簽核',
        operatorName: myName,
        operatorUid: auth.currentUser?.uid || "",
        role: roleNames[currentUserData.role] || currentUserData.role,
        time: ts,
        remark: `開案者已刪除待審子專案【${subProjName}】，系統自動撤回簽核流程並恢復為正常執行。`
      });
      updatePayload.approvalHistory = history;
    }
  }

  try {
    await updateDoc(doc(db, "projects", projId), updatePayload);

    if (didCancelApproval) {
      alert(`✅ 已刪除子專案【${subProjName}】，並自動取消最高主管簽核流程！\n專案已恢復正常並移回【未完成】清單，可繼續更新進度。`);
      setProjectFilter('ongoing');
      selectProject(projId);
    } else {
      alert(`✅ 已成功刪除子專案【${subProjName}】及所有細項！`);
      renderProjects();
    }

    if (typeof window.renderNotifications === 'function') {
      window.renderNotifications();
    }
  } catch (err) {
    console.error("刪除子專案失敗：", err);
    alert("刪除子專案失敗：" + err.message);
  }
};

// 🌟 2. 開啟「為現有子專案追加細項」彈窗
window.openAddSubTaskToSubProjModal = (projId, subProjName) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const firstSubTask = (proj.tasks || []).find(t => t.parentSubProject === subProjName);
  const assigneeId = firstSubTask?.assigneeId || proj.ownerId;
  const assigneeName = firstSubTask?.assigneeName || proj.ownerName;
  const todayStr = getTodayStr();

  const modal = document.getElementById("general-edit-modal");
  const form = document.getElementById("general-edit-form");
  const modalBox = modal.querySelector('.modal-box');
  
  if (modalBox) {
      modalBox.style.maxWidth = "800px";
      modalBox.style.width = "85vw";
      modalBox.style.minHeight = "400px";
      modalBox.style.maxHeight = "85vh";
      modalBox.style.overflowY = "auto";
  }

  document.getElementById("general-edit-title").innerText = `➕ 追加細項至子專案 [${subProjName}]`;

  const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
    b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
  );
  const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
  if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
    defaultFooter.style.display = "none";
  }

  form.innerHTML = `
    <div style="padding:10px 0;">
      <div class="form-group" style="margin-bottom:16px;">
        <label class="form-label" style="font-size:14px; font-weight:bold;">細項工作名稱 (必填)</label>
        <input type="text" id="new-subtask-name" class="input-control" placeholder="請輸入細項工作名稱..." style="font-size:14px; padding:8px 12px;" required>
      </div>
      <div style="display:flex; gap:12px; margin-bottom:16px;">
        <div style="flex:1.2;">
          <label class="form-label" style="font-size:14px; font-weight:bold;">起始日</label>
          <input type="date" id="new-subtask-start" class="input-control" value="${todayStr}" 
                 onchange="onTaskStartChange(this, 'new-subtask-end')" 
                 style="font-size:14px; padding:8px 10px;">
        </div>
        <div style="width:100px;">
          <label class="form-label" style="font-size:14px; font-weight:bold;">天數</label>
          <input type="number" id="new-subtask-days" class="input-control task-days" value="1" min="1" 
                 oninput="onTaskDaysChange(this, 'new-subtask-start', 'new-subtask-end')" 
                 style="font-size:14px; padding:8px 10px;">
        </div>
        <div style="flex:1.2;">
          <label class="form-label" style="font-size:14px; font-weight:bold;">預計完成日</label>
          <input type="date" id="new-subtask-end" class="input-control" value="${todayStr}" min="${todayStr}" 
                 onchange="onTaskEndChange(this, 'new-subtask-start', 'new-subtask-days')" 
                 style="font-size:14px; padding:8px 10px;">
        </div>
      </div>
      <div class="form-group" style="margin-bottom:16px;">
        <label class="form-label" style="font-size:14px; font-weight:bold;">負責人</label>
        <input type="text" class="input-control" value="${assigneeName} (自動承接該子專案負責人)" readonly style="background:#f1f5f9; font-size:14px; padding:8px 12px;">
      </div>
      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:24px;">
        <button type="button" class="action-btn" style="padding:8px 20px; font-size:14px;" onclick="closeGeneralEditModal()">取消</button>
        <button type="button" class="btn-primary" style="width:auto; padding:8px 24px; font-size:14px;" onclick="submitAddSubTaskToSubProj('${projId}', '${subProjName}', '${assigneeId}', '${assigneeName}')">確認追加</button>
      </div>
    </div>
  `;

  modal.classList.add("active");
};

// 🌟 3. 送出追加細項
window.submitAddSubTaskToSubProj = async (projId, subProjName, assigneeId, assigneeName) => {
  const nameInput = document.getElementById("new-subtask-name");
  const taskName = nameInput ? nameInput.value.trim() : "";
  const start = document.getElementById("new-subtask-start").value;
  const end = document.getElementById("new-subtask-end").value;

  if (!taskName) return alert("請輸入細項名稱！");
  if (!start || !end) return alert("起始日與完成日不可空白！");
  if (start > end) return alert("起始日不可大於完成日！");

  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const tasks = [...(proj.tasks || [])];

  // 移除原本暫存的「尚未建立細項」
  const cleanedTasks = tasks.filter(t => !(t.parentSubProject === subProjName && t.name.includes("尚未建立細項")));

  // 🌟 檢查該子專案目前是否處於「待同意」狀態，若是，追加的細項也必須是待同意
  const isAssigneeSelf = (assigneeId === auth.currentUser?.uid);
  const isParentPending = (proj.tasks || []).some(t => 
    t.parentSubProject === subProjName && t.assigneeId === assigneeId && t.isPendingAcceptance === true
  );
  const finalPendingState = isAssigneeSelf ? false : isParentPending;

  cleanedTasks.push({
    name: `[${subProjName}] ${taskName}`,
    start: start,
    end: end,
    progress: 0,
    isCompleted: false,
    completedAt: null,
    delayReason: "",
    lastUpdatedAt: ts,
    reportedCompleted: false,
    assigneeId: assigneeId,
    assigneeName: assigneeName,
    isSubProjectTask: true,
    parentSubProject: subProjName,
    createdAt: Date.now(),
    isPendingAcceptance: finalPendingState, // 🌟 依據母子專案狀態動態設定，不再寫死 false
    history: [{ timestamp: ts, progress: 0, type: 'create', daysPassed: 0, delayReason: '', remark: '追加子專案細項' }]
  });
  cleanedTasks.sort((a, b) => (a.start || "").localeCompare(b.start || ""));

  await updateDoc(doc(db, "projects", projId), { tasks: cleanedTasks });
  closeGeneralEditModal();
  alert(`🎉 已成功向子專案【${subProjName}】追加細項！`);
  renderProjects();
};

// 🌟 1. 協作成員彈窗 (建立者可管理，其他協作者僅供檢視)
window.openCollaboratorsModal = (projId) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  // 核心權限判斷：只有主專案建立者 (或系統管理員) 才能增刪成員
  const isOwnerOrAdmin = (proj.ownerId === auth.currentUser?.uid || currentUserData.role === 'admin');

  let memberUidSet = new Set(Array.isArray(proj.collaboratorUids) ? proj.collaboratorUids : []);
  if (!proj.collaboratorUids) {
    (proj.tasks || []).forEach(t => {
      if (t.assigneeId && t.assigneeId !== proj.ownerId) {
        memberUidSet.add(t.assigneeId);
      }
    });
  }

  const activeMembers = Array.from(memberUidSet).map(uid => {
    return allUsersList.find(u => u.uid === uid) || { uid, name: "未知人員", dept: "未知" };
  });

  const colSpan = isOwnerOrAdmin ? 4 : 3;
  let membersHtml = "";
  if (activeMembers.length === 0) {
    membersHtml = `<tr><td colspan="${colSpan}" style="text-align:center; color:var(--text-muted); padding:16px;">目前暫無其他協作成員 (僅開案者本人)</td></tr>`;
  } else {
    activeMembers.forEach(m => {
      const taskCount = (proj.tasks || []).filter(t => t.assigneeId === m.uid && !t.name?.includes("[系統通知]")).length;
      
      // 只有建立者看得到「🚫 剔除」按鈕
      const actionTd = isOwnerOrAdmin
        ? `<td style="padding:10px 8px; text-align:center;">
            <button type="button" class="action-btn danger" style="padding:2px 8px; font-size:11px;" onclick="removeCollaboratorFromProject('${proj.id}', '${m.uid}', '${m.name}')">🚫 剔除</button>
           </td>`
        : '';

      membersHtml += `
        <tr style="border-bottom: 1px solid var(--border-light);">
          <td style="padding:10px 8px; font-weight:bold;">${m.name}</td>
          <td style="padding:10px 8px;"><span class="pill" style="background:#f1f5f9; color:#334155;">${m.dept || '設計部'}</span></td>
          <td style="padding:10px 8px; font-size:12px; color:var(--text-muted);">${taskCount} 項工作</td>
          ${actionTd}
        </tr>
      `;
    });
  }

  // 只有建立者才產生成員下拉選單
  let addSectionHtml = "";
  if (isOwnerOrAdmin) {
    const candidateUsers = allUsersList.filter(u => u.uid !== proj.ownerId && !memberUidSet.has(u.uid));
    let candidateOptions = '<option value="">-- 請選擇要加入的同仁 --</option>';
    candidateUsers.forEach(u => {
      candidateOptions += `<option value="${u.uid}">${u.name} (${u.dept || '設計部'})</option>`;
    });

    addSectionHtml = `
      <div style="background:#f8fafc; border:1px solid var(--border); border-radius:8px; padding:12px 14px; margin-bottom:16px; display:flex; gap:10px; align-items:center;">
        <span style="font-weight:bold; font-size:13px; color:var(--primary); white-space:nowrap;">➕ 加入成員：</span>
        <select id="new-collab-user-select" class="input-control" style="flex:1; padding:6px 10px; font-size:13px;">
          ${candidateOptions}
        </select>
        <button type="button" class="btn-primary" style="width:auto; padding:6px 16px; font-size:13px;" onclick="addCollaboratorToProject('${proj.id}')">加入協作</button>
      </div>
    `;
  }

  const modal = document.getElementById("general-edit-modal");
  const form = document.getElementById("general-edit-form");
  const modalBox = modal.querySelector('.modal-box');
  if (modalBox) {
    modalBox.style.maxWidth = "720px";
    modalBox.style.width = "85vw";
  }

  document.getElementById("general-edit-title").innerText = `👥 專案協作成員 [${proj.title}]`;

  const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
    b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
  );
  const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
  if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
    defaultFooter.style.display = "none";
  }

  const thAction = isOwnerOrAdmin ? `<th style="width:20%; text-align:center;">操作</th>` : '';
  const viewOnlyHint = !isOwnerOrAdmin ? `<span style="font-size:12px; color:var(--text-muted); font-weight:normal; margin-left:6px;">(唯讀檢視)</span>` : '';

  form.innerHTML = `
    ${addSectionHtml}

    <div class="panel-head" style="margin-bottom:8px;">
      <span style="font-size:14px;">📋 協作成員名單 (開案者：${proj.ownerName || '未知'})${viewOnlyHint}</span>
    </div>
    <div class="table-responsive" style="max-height:280px; overflow-y:auto; border:1px solid var(--border-light); border-radius:6px;">
      <table style="width:100%; margin:0;">
        <thead style="position:sticky; top:0; background:#f8fafc;">
          <tr>
            <th style="width:${isOwnerOrAdmin ? '30%' : '35%'};">姓名</th>
            <th style="width:${isOwnerOrAdmin ? '25%' : '35%'};">部門</th>
            <th style="width:${isOwnerOrAdmin ? '25%' : '30%'};">負責工作</th>
            ${thAction}
          </tr>
        </thead>
        <tbody>
          ${membersHtml}
        </tbody>
      </table>
    </div>
    
    <div style="display:flex; justify-content:flex-end; margin-top:16px;">
      <button type="button" class="action-btn" style="padding:6px 18px;" onclick="closeGeneralEditModal()">關閉</button>
    </div>
  `;

  modal.classList.add("active");
};

// 🌟 2. 新增成員 (加上主專案建立者身分驗證)
window.addCollaboratorToProject = async (projId) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  if (proj.ownerId !== auth.currentUser?.uid && currentUserData.role !== 'admin') {
    return alert("⚠️ 權限不足！只有主專案建立者才可以新增協作成員。");
  }

  const select = document.getElementById("new-collab-user-select");
  const uid = select ? select.value : "";
  if (!uid) return alert("請選擇要加入的同仁！");

  const targetUser = allUsersList.find(u => u.uid === uid);
  const targetName = targetUser ? targetUser.name : "同仁";

  let collabUids = Array.isArray(proj.collaboratorUids) ? [...proj.collaboratorUids] : [];
  if (!proj.collaboratorUids) {
    (proj.tasks || []).forEach(t => {
      if (t.assigneeId && t.assigneeId !== proj.ownerId && !collabUids.includes(t.assigneeId)) {
        collabUids.push(t.assigneeId);
      }
    });
  }
  if (!collabUids.includes(uid)) collabUids.push(uid);

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || auth.currentUser.email.split('@')[0];
  const history = proj.approvalHistory || [];
  history.push({
    step: '👥 加入協作成員',
    operatorName: myName,
    operatorUid: auth.currentUser.uid,
    role: roleNames[currentUserData.role] || currentUserData.role,
    time: ts,
    remark: `將【${targetName}】加入專案協作成員名單`
  });

  await updateDoc(doc(db, "projects", projId), {
    collaboratorUids: collabUids,
    approvalHistory: history
  });

  // 🌟 將原本的 selectedUid 改為 uid
  sendNotificationEmail({
    targetUid: uid,
    projTitle: proj.title,
    type: '專案協作邀請',
    reason: `同仁【${currentUserData.name}】已將您加入專案【${proj.title}】的協作成員，可至系統「開放瀏覽」檢視進度。`
  });

  alert(`🎉 已將【${targetName}】加入協作成員！`);
  openCollaboratorsModal(projId);
  renderProjects();
};

// 🌟 3. 剔除成員 (加上主專案建立者身分驗證)
window.removeCollaboratorFromProject = async (projId, uid, name) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  if (proj.ownerId !== auth.currentUser?.uid && currentUserData.role !== 'admin') {
    return alert("⚠️ 權限不足！只有主專案建立者才可以剔除成員。");
  }

  if (!confirm(`⚠️ 確定要將【${name}】從此專案移出嗎？\n\n移出後該同仁將看不到此專案。\n（其原先負責的細項仍會妥善保留，日後隨時可再加入回來）`)) return;

  let collabUids = Array.isArray(proj.collaboratorUids) ? [...proj.collaboratorUids] : [];
  if (!proj.collaboratorUids) {
    (proj.tasks || []).forEach(t => {
      if (t.assigneeId && t.assigneeId !== proj.ownerId && !collabUids.includes(t.assigneeId)) {
        collabUids.push(t.assigneeId);
      }
    });
  }
  collabUids = collabUids.filter(id => id !== uid);

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || auth.currentUser.email.split('@')[0];
  const history = proj.approvalHistory || [];
  history.push({
    step: '🚫 移出協作成員',
    operatorName: myName,
    operatorUid: auth.currentUser.uid,
    role: roleNames[currentUserData.role] || currentUserData.role,
    time: ts,
    remark: `將【${name}】移出協作成員名單`
  });

  await updateDoc(doc(db, "projects", projId), {
    collaboratorUids: collabUids,
    approvalHistory: history
  });

  alert(`✅ 已將【${name}】移出專案協作名單！`);
  openCollaboratorsModal(projId);
  renderProjects();
};

window.openApprovalLogModal = (projId) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj || !proj.approvalHistory) return alert("此專案尚無簽核歷程！");

  let html = `
    <div class="panel-head" style="margin-bottom:12px;"><span>📜 專案簽核與指派歷程 [${proj.title}]</span></div>
    <div class="table-responsive" style="max-height:350px; overflow-y:auto;">
      <table style="width:100%;">
        <thead>
          <tr>
            <th style="width:20%">階段動作</th>
            <th style="width:18%">操作人員</th>
            <th style="width:22%">時間</th>
            <th style="width:40%">說明 / 備註</th>
          </tr>
        </thead>
        <tbody>
  `;

  proj.approvalHistory.forEach(h => {
    html += `
      <tr>
        <td style="font-weight:bold; color:var(--primary);">${h.step}</td>
        <td>${h.operatorName} <small style="color:#64748b;">(${h.role})</small></td>
        <td style="font-size:12px; color:#64748b;">${h.time}</td>
        <td style="word-break:break-all;">${h.remark || '-'}</td>
      </tr>
    `;
  });

  html += `</tbody></table></div>`;

  const form = document.getElementById("general-edit-form");
  document.getElementById("general-edit-title").innerText = "專案簽核歷程";
  form.innerHTML = html;

  // 🌟 核心：隱藏彈窗底部的「儲存修改 / 確認」按鈕
  const submitBtn = document.querySelector("#general-edit-modal button[type='submit']") || 
                    document.querySelector("#general-edit-modal .btn-primary");
  if (submitBtn) {
    submitBtn.style.display = "none";
  }

  document.getElementById("general-edit-modal").classList.add("active");
};

window.assignCollabProject = async (projId, nextAssigneeUid, note) => {
  const proj = allProjectsData.find(p => p.id === projId);
  const targetUser = allUsersList.find(u => u.uid === nextAssigneeUid);
  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || "主管";

  const isTargetStaff = (targetUser.role === 'staff');
  const nextStatus = isTargetStaff ? 'pending_staff_accept' : 'pending_collab_dispatch';

  const history = proj.approvalHistory || [];
  history.push({
    step: isTargetStaff ? '指派至執行人員 (待確認)' : '轉交指派',
    operatorName: myName,
    operatorUid: auth.currentUser.uid,
    role: roleNames[currentUserData.role],
    time: ts,
    remark: note || `指派給 ${targetUser.name}`
  });

  await updateDoc(doc(db, "projects", projId), {
    "approvalConfig.approvalStatus": nextStatus,
    "approvalConfig.currentAssigneeUid": targetUser.uid,
    approvalHistory: history
  });

  alert(`已成功指派給 ${targetUser.name}！`);
};

// 🌟 1. 核准開案 / 協作簽核 (支援單一開案與多數指派全部核准)
window.approveProjectApproval = async (projId) => {
  if (!confirm("確定核准此專案嗎？\n核准後，專案將正式生效，並通知相關負責人接收任務。")) return;
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || "主管";
  const history = proj.approvalHistory || [];
  
  // 🌟 動態判斷是「一般開案核准」還是「協作核准」
  const isCollab = proj.approvalConfig?.isApplyCollab;
  const actionName = isCollab ? '協作核准' : '開案核准';

  history.push({
    step: `✅ 已${actionName}`,
    operatorName: myName,
    operatorUid: auth.currentUser.uid,
    role: roleNames[currentUserData.role] || currentUserData.role,
    time: ts,
    remark: `主管已${actionName}`
  });

  const tasks = [...(proj.tasks || [])];
  
  // 🌟 給申請人的系統通知 (動態文字)
  tasks.push({
    name: `[系統通知] 您的專案 [${proj.title}] 已被主管【${myName}】✅ ${actionName}`,
    start: getTodayStr(),
    end: getTodayStr(),
    progress: 100,
    isCompleted: true,
    isSubProjectTask: true,
    parentSubProject: "專案審核通知",
    assigneeId: proj.ownerId,
    assigneeName: proj.ownerName || '開案人',
    isPendingAcceptance: false,
    isSystemNotifUnread: true, // 標記為未讀，通知紅點才會出現
    assignedByUid: auth.currentUser.uid,
    assignedByName: myName,
    assignedAt: ts,
    history: [{ timestamp: ts, progress: 100, type: 'create', daysPassed: 0, delayReason: '', remark: `主管已${actionName}` }]
  });

  // 寫入 Firebase，專案正式生效 (active)，並清空主管的待辦駐留
  await updateDoc(doc(db, "projects", projId), {
    status: 'active',
    tasks: tasks,
    "approvalConfig.approvalStatus": 'approved',
    "approvalConfig.currentAssigneeUid": "", // 👈 清空指派人，避免卡在主管身上
    approvalHistory: history
  });

  // 🌟 1. 發信通知「開案申請人」
  sendNotificationEmail({
    targetUid: proj.ownerId,
    projTitle: proj.title,
    type: `專案${actionName}通知`,
    reason: `主管【${myName}】已${actionName}專案【${proj.title}】，專案已正式生效！`,
    senderName: myName
  });

  // 🌟 2. 如果是協作指派，找出所有待接收的負責人，發信通知他們來系統點擊「同意接收」
  if (isCollab) {
    const notifiedUids = new Set();
    tasks.forEach(t => {
      if (t.isSubProjectTask && t.isPendingAcceptance && t.assigneeId && t.assigneeId !== proj.ownerId) {
        if (!notifiedUids.has(t.assigneeId)) {
          notifiedUids.add(t.assigneeId);
          sendNotificationEmail({
            targetUid: t.assigneeId,
            projTitle: proj.title,
            type: '子專案指派通知',
            reason: `主管【${myName}】已核准跨部門協作專案【${proj.title}】並將其中的子專案指派予您，請至系統「系統通知」確認是否接收。`,
            senderName: myName
          });
        }
      }
    });
  }

  alert(`✅ 已成功${actionName}！相關人員皆已發送通知。`);
  renderProjects();
};

// 🌟 2. 退回專案簽核
// 🌟 退回專案簽核
window.rejectProjectApproval = async (projId) => {
  const reason = prompt("【退回審核】請輸入退回原因 (必填)：", "");
  if (reason === null) return; 
  if (!reason.trim()) return alert("⚠️ 退回必須填寫具體原因，請重新操作！");

  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || auth.currentUser.email.split('@')[0];
  const history = proj.approvalHistory || [];
  
  history.push({
    step: '❌ 退回審核',
    operatorName: myName,
    operatorUid: auth.currentUser.uid,
    role: roleNames[currentUserData.role] || currentUserData.role,
    time: ts,
    remark: `退回原因: ${reason.trim()}`
  });

  // 🌟 關鍵：將「系統通知任務」指派給開案者 (proj.ownerId)，讓申請者的通知紅點亮起
  const tasks = [...(proj.tasks || [])];
  tasks.push({
    name: `[系統通知] 您的專案 [${proj.title}] 簽核已被退回 (原因: ${reason.trim()})`,
    start: getTodayStr(),
    end: getTodayStr(),
    progress: 100,
    isCompleted: true,
    isSubProjectTask: true,
    parentSubProject: "專案審核通知",
    assigneeId: proj.ownerId,
    assigneeName: proj.ownerName || '開案人',
    isPendingAcceptance: false,
    isSystemNotifUnread: true, // 標記為未讀，通知紅點才會出現
    assignedByUid: auth.currentUser.uid,
    assignedByName: myName,
    assignedAt: ts,
    history: [{ timestamp: ts, progress: 100, type: 'create', daysPassed: 0, delayReason: '', remark: `專案簽核被退回: ${reason.trim()}` }]
  });

  // 寫入 Firebase
  await updateDoc(doc(db, "projects", projId), {
    status: 'rejected',
    tasks: tasks,
    "approvalConfig.approvalStatus": 'rejected',
    "approvalConfig.rejectReason": reason.trim(),
    approvalHistory: history
  });

  // 🌟 [補上] 發信通知開案申請人專案已被退回
  sendNotificationEmail({
    targetUid: proj.ownerId,
    projTitle: proj.title,
    type: '專案簽核退回通知',
    reason: `專案簽核已被退回。退回原因：${reason.trim()}`,
    senderName: myName
  });

  alert("✅ 已退回專案簽核，並已發送通知給開案申請人！");
  renderProjects();
};

// 🌟 4. 階層指派彈窗與執行
window.openDispatchModal = (projId) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const myRole = currentUserData.role;
  const myDept = currentUserData.dept || "設計部";
  const isTopOrAdmin = (myRole === 'admin' || myRole === 'top_manager');
  const isSenior = (myRole === 'senior_manager');

  let eligibleUsers = [];

  if (isTopOrAdmin) {
    // 第一關：最高主管 & 管理員 -> 可指派所有人 (排除自己)
    eligibleUsers = allUsersList.filter(u => u.uid !== auth.currentUser.uid);
  } else if (isSenior) {
    // 第二關：高級主管 -> 可指派主管與人員
    eligibleUsers = allUsersList.filter(u => u.uid !== auth.currentUser.uid && u.role !== 'top_manager' && u.role !== 'admin');
  } else {
    // 第三關：部門主管 -> 只能指派同單位人員
    eligibleUsers = allUsersList.filter(u => (u.dept || "設計部") === myDept && u.uid !== auth.currentUser.uid && (u.role === 'staff' || u.role === 'assistant_manager'));
  }

  if (eligibleUsers.length === 0) {
    return alert("目前沒有可供指派的名單！若需執行請直接點選【承接】。");
  }

  // 🌟 1. 設定職級排序權重 (職級由高至低排)
  const rolePriority = { top_manager: 1, senior_manager: 2, manager: 3, assistant_manager: 4, staff: 5, admin: 6 };

  // 🌟 2. 依照部門與職級結構化產生分組選單
  let options = '<option value="">-- 請選擇指派對象 --</option>';

  // 🌟 核心修復：動態合併「系統設定部門」與「人員實際所屬部門」
  const allDepts = Array.from(new Set([
    ...(Array.isArray(departmentList) ? departmentList : []),
    ...eligibleUsers.map(u => u.dept || "未指定部門")
  ]));

  allDepts.forEach(dept => {
    // 找出該部門內符合指派條件的同仁
    const deptMembers = eligibleUsers.filter(u => (u.dept || "設計部") === dept);

    if (deptMembers.length > 0) {
      // 部門內成員按職級排序
      deptMembers.sort((a, b) => (rolePriority[a.role] || 99) - (rolePriority[b.role] || 99));

      // 以粗體群組標籤區隔各個部門
      options += `<optgroup label="🏢 ${dept} (${deptMembers.length} 人)">`;
      deptMembers.forEach(u => {
        options += `<option value="${u.uid}">${u.name} ── ${roleNames[u.role] || u.role}</option>`;
      });
      options += `</optgroup>`;
    }
  });

  const modal = document.getElementById("general-edit-modal");
  const form = document.getElementById("general-edit-form");
  const modalBox = modal.querySelector('.modal-box');
  
  if (modalBox) modalBox.style.display = '';

  document.getElementById("general-edit-title").innerText = `👥 階層協作指派 [${proj.title}]`;

  const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
    b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
  );
  const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
  if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
    defaultFooter.style.display = "none";
  }

  form.innerHTML = `
    <div class="form-group">
      <label class="form-label">選擇被指派主管 / 人員</label>
      <select id="dispatch-target-uid" class="input-control">${options}</select>
    </div>
    <div class="form-group">
      <label class="form-label">指派備註說明 (選填)</label>
      <textarea id="dispatch-note" class="input-control" rows="3" placeholder="請填寫指派工作要求或說明..."></textarea>
    </div>
    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
      <button type="button" class="action-btn" onclick="closeGeneralEditModal()">取消</button>
      <button type="button" class="btn-primary" style="width:auto; padding:6px 16px;" onclick="event.preventDefault(); event.stopPropagation(); submitDispatchProject('${proj.id}')">確認指派</button>
    </div>
  `;

  modal.classList.add("active");
};

// 🌟 指派時：只轉交簽核權限，不動細項負責人
window.submitDispatchProject = async (projId) => {
  const targetUid = document.getElementById("dispatch-target-uid")?.value;
  const note = document.getElementById("dispatch-note")?.value.trim();
  if (!targetUid) return alert("請選擇指派對象！");

  closeGeneralEditModal();
  document.getElementById("general-edit-modal")?.classList.remove("active");

  const targetUser = allUsersList.find(u => u.uid === targetUid);
  const proj = allProjectsData.find(p => p.id === projId);
  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || "主管";

  const isStaff = (targetUser?.role === 'staff');
  const history = proj.approvalHistory || [];

  history.push({
    step: isStaff ? '指派至執行人員 (待確認)' : '轉交主管指派',
    operatorName: myName,
    operatorUid: auth.currentUser.uid,
    role: roleNames[currentUserData.role] || currentUserData.role,
    time: ts,
    remark: note ? `${note} (指派給 ${targetUser.name})` : `指派給 ${targetUser.name}`
  });

  await updateDoc(doc(db, "projects", projId), {
    "approvalConfig.currentStage": isStaff ? 'staff' : 'manager',
    "approvalConfig.currentAssigneeUid": targetUser.uid,
    "approvalConfig.currentAssigneeName": targetUser.name,
    "approvalConfig.lastDispatchedByUid": auth.currentUser.uid,
    approvalHistory: history
  });

  sendNotificationEmail({
    targetUid: targetUid,
    projTitle: proj.title,
    type: '專案指派審核通知',
    reason: note ? `主管指派專案【${proj.title}】予您。指派備註：${note}` : `主管已核准專案【${proj.title}】並指派由您負責，請至系統待處理事項確認承接。`,
    senderName: myName
  });

  alert(`✅ 已成功指派給 ${targetUser.name}！該專案已自您的待辦清單移出。`);
  renderProjects();
};

// 🌟 點擊專案名稱直接前往專案看細項
window.viewProjectFromNotif = (ownerId, ownerName, projId, status) => {
    switchViewingUser(ownerId, ownerName);
    if (status === 'pending_approval' || status === 'rejected') {
        setProjectFilter('pending_approval');
    } else {
        setProjectFilter('ongoing');
    }
    switchNav('tab-projects', '專案進度', document.querySelector('li[onclick*="tab-projects"]'));
    setTimeout(() => {
        selectProject(projId);
    }, 150);
};

// 🌟 承接協作專案：不論階級是誰，按下承接後，專案生效並將未完成細項轉給承接人
window.selfAcceptCollabProject = async (projId) => {
  if (!confirm("確定要承接此協作專案嗎？\n承接後專案將正式生效，所有任務細項將由您負責，並加入您的【未完成】清單中。")) return;
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || auth.currentUser.email.split('@')[0];
  const myUid = auth.currentUser.uid;
  const history = proj.approvalHistory || [];

  history.push({
    step: '💼 承接專案',
    operatorName: myName,
    operatorUid: myUid,
    role: roleNames[currentUserData.role] || currentUserData.role,
    time: ts,
    remark: `${myName} 已確認承接此協作專案，負責執行`
  });

  // 只要按下「承接」，將所有未完成的細項負責人正式切換為當前承接人
  const updatedTasks = (proj.tasks || []).map(t => {
    if (t.name && t.name.includes("[系統通知]")) {
      return { ...t, isSystemNotifUnread: false };
    }
    if (!t.isCompleted) {
      return {
        ...t,
        assigneeId: myUid,
        assigneeName: myName,
        isPendingAcceptance: false
      };
    }
    return t;
  });

  let collabUids = Array.isArray(proj.collaboratorUids) ? [...proj.collaboratorUids] : [];
  if (!collabUids.includes(myUid)) {
    collabUids.push(myUid);
  }

  await updateDoc(doc(db, "projects", projId), {
    status: 'active',
    collaboratorUids: collabUids,
    "approvalConfig.approvalStatus": 'approved',
    "approvalConfig.currentAssigneeUid": "",
    approvalHistory: history,
    tasks: updatedTasks
  });

  alert("🎉 您已成功承接此專案！任務細項已轉交由您負責，並已加入您的【未完成】清單。");
  renderProjects();
  if (window.renderNotifications) window.renderNotifications();
};

// 🌟 開啟「重新送審」彈窗
window.openResubmitModal = (projId) => {
  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const lastRejectLog = (proj.approvalHistory || []).slice().reverse().find(h => h.step.includes('退回'));
  const rejectReasonDisplay = lastRejectLog ? `<div style="background:#fee2e2; color:#991b1b; padding:8px 12px; border-radius:6px; margin-bottom:12px; font-size:13px;"><b>主管退回原因：</b>${lastRejectLog.remark}</div>` : '';

  const modal = document.getElementById("general-edit-modal");
  const form = document.getElementById("general-edit-form");
  const modalBox = modal.querySelector('.modal-box');
  
  if (modalBox) modalBox.style.display = '';

  document.getElementById("general-edit-title").innerText = `🔄 專案重新送審 [${proj.title}]`;

  const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
    b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
  );
  const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
  if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
    defaultFooter.style.display = "none";
  }

  const isPreviouslyCollab = proj.approvalConfig?.isApplyCollab || false;

  form.innerHTML = `
    ${rejectReasonDisplay}
    <div class="form-group" style="margin-bottom:14px;">
      <label class="form-label" style="font-weight:bold;">請選擇送審類型：</label>
      <div style="display:flex; gap:20px; margin-top:6px;">
        <label style="cursor:pointer; display:flex; align-items:center; gap:6px;">
          <input type="radio" name="resubmit_type" value="collab" ${isPreviouslyCollab ? 'checked' : ''} style="cursor:pointer;">
          <span>👥 協作流程</span>
        </label>
        <label style="cursor:pointer; display:flex; align-items:center; gap:6px;">
          <input type="radio" name="resubmit_type" value="approval" ${!isPreviouslyCollab ? 'checked' : ''} style="cursor:pointer;">
          <span>📝 專案簽核</span>
        </label>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label" style="font-weight:bold;">送審說明 / 調整備註 (必填)：</label>
      <div id="resubmit-quill-container" style="background:#fff; min-height:120px;"></div>
    </div>
    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
      <button type="button" class="action-btn" onclick="closeGeneralEditModal()">取消</button>
      <button type="button" class="btn-primary" style="width:auto; padding:6px 16px; background:#4f46e5;" onclick="submitProjectResubmit('${proj.id}')">重新送審</button>
    </div>
  `;

  modal.classList.add("active");

  setTimeout(() => {
    const editorContainer = document.getElementById('resubmit-quill-container');
    if (editorContainer && !editorContainer.classList.contains('ql-container')) {
      window.resubmitQuill = new Quill('#resubmit-quill-container', {
        modules: { toolbar: toolbarOptions },
        theme: 'snow',
        placeholder: '請說明已根據退回意見所做的修改，或重新送審的理由...'
      });
    }
    if (window.resubmitQuill) {
      window.resubmitQuill.root.innerHTML = proj.approvalConfig?.approvalDesc || '';
    }
  }, 80);
};

// 🌟 送出「重新送審」
window.submitProjectResubmit = async (projId) => {
  const desc = window.resubmitQuill ? window.resubmitQuill.root.innerHTML.trim() : "";
  if (!desc || desc === '<p><br></p>') return alert("請填寫送審說明！");

  const selectedType = document.querySelector('input[name="resubmit_type"]:checked')?.value || 'approval';
  const isApplyCollab = (selectedType === 'collab');

  const proj = allProjectsData.find(p => p.id === projId);
  if (!proj) return;

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const myName = currentUserData.name || auth.currentUser.email.split('@')[0];
  const history = proj.approvalHistory || [];

  history.push({
    step: isApplyCollab ? '🔄 重新送審 (協作流程)' : '🔄 重新送審 (專案簽核)',
    operatorName: myName,
    operatorUid: auth.currentUser.uid,
    role: roleNames[currentUserData.role] || currentUserData.role,
    time: ts,
    remark: desc,
    targetRole: isApplyCollab ? '待主管指派協作' : '待主管簽核同意'
  });

  await updateDoc(doc(db, "projects", projId), {
    status: 'pending_approval',
    approvalConfig: {
      isNeedApproval: true,
      isApplyCollab: isApplyCollab,
      approvalDesc: desc,
      currentStage: 'top_manager',
      currentAssigneeUid: "",
      approvalStatus: isApplyCollab ? 'pending_collab_dispatch' : 'pending_top_approval'
    },
    approvalHistory: history
  });

  sendNotificationEmail({
    targetRole: 'top_manager',
    projTitle: proj.title,
    type: '專案簽核審查通知',
    reason: desc || '專案已重新送交簽核，請撥冗至系統審查指派。',
    senderName: myName
  });
  
  closeGeneralEditModal();
  alert("🎉 專案已成功重新送審！");
  renderProjects();
};

window.initManualModalUI = function() {
  if (document.getElementById("btn-open-system-manual")) return;

  // 1. 建立純圖示按鈕 (透明背景、微調邊距避免擠壓 v2.0)
  const manualBtn = document.createElement("button");
  manualBtn.type = "button";
  manualBtn.id = "btn-open-system-manual";
  manualBtn.title = "查看全系統功能說明與操作手冊 (SOP)";
  manualBtn.innerHTML = "📖";
  manualBtn.style.cssText = `
    margin-left: 3px;
    margin-right: 0;
    padding: 0;
    font-size: 14px;
    background: transparent;
    border: none;
    cursor: pointer;
    vertical-align: middle;
    display: inline-flex;
    align-items: center;
    line-height: 1;
    user-select: none;
    transition: transform 0.15s ease;
  `;
  manualBtn.onmouseover = () => { manualBtn.style.transform = "scale(1.2)"; };
  manualBtn.onmouseout = () => { manualBtn.style.transform = "scale(1)"; };

  manualBtn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.openSystemManualModal();
  };

  // 2. 精確鎖定版本標籤 (.version-tag) 並插入在其右側 (後方)
  const versionTag = document.querySelector(".version-tag");

  if (versionTag && versionTag.parentNode) {
    versionTag.parentNode.insertBefore(manualBtn, versionTag.nextSibling);
  }
  
  // 3. 建立 1/2 寬度的專屬獨立彈窗容器 (內嵌全功能與完整 6 大 SOP，支援 ESC 與點擊背景關閉)
  if (!document.getElementById("system-manual-modal")) {
    const modalDiv = document.createElement("div");
    modalDiv.id = "system-manual-modal";
    modalDiv.className = "modal";
    modalDiv.style.cssText = `
      display: none;
      position: fixed;
      top: 0; left: 0;
      width: 100vw; height: 100vh;
      background: rgba(15, 23, 42, 0.65);
      z-index: 99999;
      justify-content: center;
      align-items: center;
      backdrop-filter: blur(4px);
    `;

    // 🌟 點擊彈窗外圍深色遮罩直接關閉
    modalDiv.onclick = (e) => {
      if (e.target === modalDiv) {
        window.closeSystemManualModal();
      }
    };

    modalDiv.innerHTML = `
      <div id="system-manual-box" style="
        background: #ffffff;
        width: 52vw;
        max-width: 960px;
        min-width: 340px;
        height: 85vh;
        max-height: calc(100vh - 40px);
        box-sizing: border-box;
        border-radius: 12px;
        box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        border: 1px solid #cbd5e1;
        animation: fadeInManual 0.2s ease-out;
      ">
        <!-- 彈窗頂部 Header (始終固定在頂部，不隨滾動或字體縮放消失) -->
        <div style="
          padding: 12px 20px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-shrink: 0;
        ">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 20px;">📘</span>
            <span style="font-size: 16px; font-weight: bold; color: #0f172a;">專案管理進度追蹤系統 (PMS) 功能索引與 SOP 手冊</span>
          </div>
          <button type="button" onclick="window.closeSystemManualModal()" style="
            background: transparent;
            border: none;
            font-size: 22px;
            font-weight: bold;
            color: #64748b;
            cursor: pointer;
            padding: 2px 8px;
            line-height: 1;
          " title="關閉手冊 (ESC)">✕</button>
        </div>

        <!-- 彈窗內容區 (滾動閱覽，支援外層字體小中大縮放) -->
        <div style="
          flex: 1;
          padding: 20px 24px;
          overflow-y: auto;
          line-height: 1.6;
          color: #334155;
          font-size: 13.5px;
        ">
          <div style="background: #eff6ff; border-left: 4px solid #3b82f6; padding: 10px 14px; border-radius: 4px; margin-bottom: 16px;">
            <b style="color: #1d4ed8;">📌 核心原則：</b> 系統採嚴格工作日推算（自動排除國定假日與六日），支援開案 7 日寬限期、跨部門階層審核指派、動態停復工時程展延與週報已閱結轉鎖定。
          </div>
        </div>

        <!-- 彈窗底部 Footer -->
        <div style="
          padding: 10px 20px;
          background: #f8fafc;
          border-top: 1px solid #e2e8f0;
          display: flex;
          justify-content: flex-end;
          flex-shrink: 0;
        ">
          <button type="button" onclick="window.closeSystemManualModal()" style="
            padding: 6px 18px;
            background: #4f46e5;
            color: #ffffff;
            font-size: 13px;
            font-weight: bold;
            border: none;
            border-radius: 6px;
            cursor: pointer;
          ">關閉手冊 (ESC)</button>
        </div>
      </div>
    `;

    document.body.appendChild(modalDiv);

    const style = document.createElement("style");
    style.innerHTML = `
      @keyframes fadeInManual {
        from { opacity: 0; transform: scale(0.97); }
        to { opacity: 1; transform: scale(1); }
      }
      @media (max-width: 850px) {
        #system-manual-box {
          width: 95vw !important;
          height: 92vh !important;
        }
      }
    `;
    document.head.appendChild(style);
  }
};

// 🌟 全域 ESC 鍵監聽
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" || e.key === "Esc") {
    const manualModal = document.getElementById("system-manual-modal");
    if (manualModal && manualModal.style.display === "flex") {
      window.closeSystemManualModal();
    }
  }
});

window.openSystemManualModal = function() {
  const modal = document.getElementById("system-manual-modal");
  if (modal) modal.style.display = "flex";
};

window.closeSystemManualModal = function() {
  const modal = document.getElementById("system-manual-modal");
  if (modal) modal.style.display = "none";
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => setTimeout(window.initManualModalUI, 300));
} else {
  setTimeout(window.initManualModalUI, 300);
}

// ===================================================
// 🌟 多專案草稿管理系統
// ===================================================
function getDraftStorageKey() {
  const uid = auth.currentUser?.uid || "guest";
  return `pms_project_drafts_v2_${uid}`;
}

function getAllDrafts() {
  const key = getDraftStorageKey();
  const raw = localStorage.getItem(key);
  if (!raw) return [];
  try {
    return JSON.parse(raw) || [];
  } catch (e) {
    return [];
  }
}

window.checkDraftStatus = function() {
  const drafts = getAllDrafts();
  const btnLoad = document.getElementById("btn-load-draft");
  const countSpan = document.getElementById("draft-count-num");

  if (drafts.length > 0) {
    if (btnLoad) btnLoad.style.display = "inline-block";
    if (countSpan) countSpan.innerText = drafts.length;
  } else {
    if (btnLoad) btnLoad.style.display = "none";
    if (countSpan) countSpan.innerText = "0";
  }
};

window.saveProjectDraft = function() {
  const title = document.getElementById("proj-name")?.value.trim() || "";
  const color = document.getElementById("proj-color")?.value || "bar-primary";
  
  if (!title) {
    return alert("請先填寫「主專案名稱」，以便系統為您分類儲存這份草稿！");
  }

  const collabCheckboxes = document.querySelectorAll('input[name="collab_dept"]:checked');
  const collaborators = Array.from(collabCheckboxes).map(cb => cb.value);

  const isNeedApproval = document.getElementById("chk-need-approval")?.checked || false;
  const isApplyCollab = document.getElementById("chk-apply-collab")?.checked || false;
  const approvalDesc = approvalQuill ? approvalQuill.root.innerHTML.trim() : "";

  const tasks = [];
  const allRows = document.querySelectorAll('#task-list-container > .form-row');

  for (let row of allRows) {
    if (row.classList.contains('task-row')) {
      tasks.push({
        type: 'task',
        name: row.querySelector('.task-name')?.value || "",
        start: row.querySelector('.task-start')?.value || "",
        days: row.querySelector('.task-days')?.value || "1",
        end: row.querySelector('.task-end')?.value || ""
      });
    } else if (row.classList.contains('subproject-row')) {
      const subName = row.querySelector('.subproject-name')?.value || "";
      const assigneeSelect = row.querySelector('.subproject-assignee');
      const assigneeId = assigneeSelect ? assigneeSelect.value : "";
      const isProcure = row.querySelector('.subproject-is-procure')?.checked || false;
      const isSyncDate = row.querySelector('.subproject-sync-date')?.checked || false;

      const subTasks = [];
      row.querySelectorAll('.sub-task-item').forEach(st => {
        subTasks.push({
          name: st.querySelector('.sub-task-name')?.value || "",
          start: st.querySelector('.sub-task-start')?.value || "",
          days: st.querySelector('.sub-task-days')?.value || "1",
          end: st.querySelector('.sub-task-end')?.value || "",
          isApproval: st.classList.contains('is-approval-task')
        });
      });

      tasks.push({
        type: 'subproject',
        name: subName,
        assigneeId: assigneeId,
        isProcure: isProcure,
        isSyncDate: isSyncDate,
        subTasks: subTasks
      });
    }
  }

  let drafts = getAllDrafts();
  const existingIdx = drafts.findIndex(d => d.title === title);

  // 🌟 若已存在相同專案名稱的草稿，跳出詢問視窗
  if (existingIdx >= 0) {
    const isConfirmOverwrite = confirm(`⚠️ 已存在專案名稱為【${title}】的草稿（儲存於 ${drafts[existingIdx].savedAt}）。\n\n是否確定要覆蓋此草稿？`);
    if (!isConfirmOverwrite) return; // 使用者按取消，終止儲存
  }

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const newDraft = {
    id: existingIdx >= 0 ? drafts[existingIdx].id : 'draft_' + Date.now(),
    title,
    color,
    collaborators,
    isNeedApproval,
    isApplyCollab,
    approvalDesc,
    tasks,
    savedAt: ts
  };

  if (existingIdx >= 0) {
    drafts[existingIdx] = newDraft;
  } else {
    drafts.unshift(newDraft);
  }

  localStorage.setItem(getDraftStorageKey(), JSON.stringify(drafts));
  window.checkDraftStatus();
  alert(`💾 草稿【${title}】已成功儲存！共保留 ${drafts.length} 個草稿。下次點「📂 載入草稿」即可選擇編輯。`);
};

window.openDraftListModal = function() {
  const drafts = getAllDrafts();
  if (drafts.length === 0) return alert("目前沒有已儲存的專案草稿！");

  const modal = document.getElementById("general-edit-modal");
  const form = document.getElementById("general-edit-form");
  const modalBox = modal.querySelector('.modal-box');
  
  if (modalBox) {
    modalBox.style.maxWidth = "760px";
    modalBox.style.width = "90vw";
  }

  document.getElementById("general-edit-title").innerText = `📂 選擇要繼續編輯的專案草稿 (${drafts.length} 份)`;

  const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
    b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
  );
  const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
  if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
    defaultFooter.style.display = "none";
  }

  let tableRows = "";
  drafts.forEach((d) => {
    const taskCount = (d.tasks || []).length;
    tableRows += `
      <tr style="border-bottom: 1px solid var(--border-light);">
        <td style="padding: 12px 8px; font-weight: bold; color: var(--primary); font-size: inherit;">🗂️ ${d.title}</td>
        <td style="padding: 12px 8px; color: #334155; font-size: inherit;">${taskCount} 個項目/子專案</td>
        <td style="padding: 12px 8px; color: #475569; font-size: inherit;">${d.savedAt}</td>
        <td style="padding: 12px 8px; text-align: center; white-space: nowrap;">
          <button type="button" class="action-btn" style="background:#10b981; color:#fff; border:none; padding:5px 12px; font-weight:bold; margin-right:4px;" onclick="loadSpecificDraft('${d.id}')">✏️ 載入編輯</button>
          <button type="button" class="action-btn danger" style="padding:5px 10px;" onclick="deleteSpecificDraft('${d.id}', '${d.title}')">🗑️ 刪除</button>
        </td>
      </tr>
    `;
  });

  form.innerHTML = `
    <div class="table-responsive" style="max-height: 380px; overflow-y: auto;">
      <table style="width: 100%; border-collapse: collapse;">
        <thead>
          <tr style="background: #f8fafc; text-align: left;">
            <th style="width: 35%; padding: 8px;">草稿專案名稱</th>
            <th style="width: 25%; padding: 8px;">規劃內容</th>
            <th style="width: 25%; padding: 8px;">最後儲存時間</th>
            <th style="width: 15%; padding: 8px; text-align: center;">操作</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows}
        </tbody>
      </table>
    </div>
    <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 16px;">
      <button type="button" class="action-btn danger" onclick="clearAllDrafts()" style="padding: 6px 12px; font-size: 12px;">🗑️ 清空所有草稿</button>
      <button type="button" class="action-btn" onclick="closeGeneralEditModal()" style="padding: 6px 18px;">關閉</button>
    </div>
  `;

  modal.classList.add("active");
};

window.loadSpecificDraft = function(draftId) {
  const drafts = getAllDrafts();
  const draft = drafts.find(d => d.id === draftId);
  if (!draft) return alert("找不到此份草稿！");

  if (!confirm(`確定要載入專案草稿【${draft.title}】嗎？\n這將會替換您目前開案表單中的所有內容。`)) return;

  try {
    document.getElementById("proj-name").value = draft.title || "";
    document.getElementById("proj-color").value = draft.color || "bar-primary";

    if (typeof renderCollabCheckboxes === 'function') {
      renderCollabCheckboxes(draft.collaborators || []);
    }

    const chkApproval = document.getElementById("chk-need-approval");
    const chkCollab = document.getElementById("chk-apply-collab");
    if (chkApproval) {
      chkApproval.checked = !!draft.isNeedApproval;
      window.toggleApprovalOptions(draft.isNeedApproval);
    }
    if (chkCollab) chkCollab.checked = !!draft.isApplyCollab;
    if (approvalQuill && draft.approvalDesc) {
      setTimeout(() => {
        if (approvalQuill) approvalQuill.root.innerHTML = draft.approvalDesc;
      }, 100);
    }

    const container = document.getElementById("task-list-container");
    container.innerHTML = "";

    if (Array.isArray(draft.tasks) && draft.tasks.length > 0) {
      draft.tasks.forEach(t => {
        if (t.type === 'task') {
          const div = document.createElement('div');
          div.className = "form-row task-row";
          div.style.marginBottom = "8px";
          div.innerHTML = `
            <div class="form-group" style="margin:0; flex:3;"><input type="text" class="input-control task-name" placeholder="細項名稱" value="${t.name}"></div>
            <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-start" value="${t.start}" onchange="onTaskStartChange(this, null)"></div>
            <div class="form-group" style="margin:0; width:65px; flex-shrink:0;"><input type="number" min="1" class="input-control task-days" value="${t.days || 1}" placeholder="天數" title="工作天數" oninput="onTaskDaysChange(this, null, null)"></div>
            <div class="form-group" style="margin:0; flex:1.5;"><input type="date" class="input-control task-end" value="${t.end}" min="${t.start}" onchange="onTaskEndChange(this, null, null)"></div>
            <div style="display:flex; gap:4px; margin:0; flex-shrink:0;">
              <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, -1)" title="上移">↑</button>
              <button type="button" class="action-btn btn-sort" onclick="moveTaskRow(this, 1)" title="下移">↓</button>
              <button type="button" class="action-btn danger" onclick="this.closest('.task-row').remove()" style="padding:8px 10px;">X</button>
            </div>
          `;
          container.appendChild(div);
        } else if (t.type === 'subproject') {
          window.addSubProjectRow(t.name, t.assigneeId, t.subTasks || []);
          const lastSubRow = container.querySelector('.subproject-row:last-child');
          if (lastSubRow) {
            const procureCb = lastSubRow.querySelector('.subproject-is-procure');
            if (procureCb) procureCb.checked = !!t.isProcure;
            const syncCb = lastSubRow.querySelector('.subproject-sync-date');
            if (syncCb) syncCb.checked = !!t.isSyncDate;
          }
        }
      });
    } else {
      addTaskRow();
    }

    closeGeneralEditModal();
    alert(`✅ 已成功載入草稿【${draft.title}】！`);
  } catch (e) {
    alert("載入草稿失敗：" + e.message);
  }
};

window.deleteSpecificDraft = function(draftId, title) {
  if (!confirm(`確定要刪除草稿【${title}】嗎？`)) return;

  let drafts = getAllDrafts();
  drafts = drafts.filter(d => d.id !== draftId);
  localStorage.setItem(getDraftStorageKey(), JSON.stringify(drafts));
  
  window.checkDraftStatus();
  if (drafts.length > 0) {
    window.openDraftListModal();
  } else {
    closeGeneralEditModal();
    alert("所有草稿已清空！");
  }
};

window.clearAllDrafts = function() {
  if (!confirm("⚠️ 確定要刪除所有已儲存的草稿嗎？此動作無法復原！")) return;
  localStorage.removeItem(getDraftStorageKey());
  window.checkDraftStatus();
  closeGeneralEditModal();
  alert("🗑️ 所有草稿已全部清空！");
};

window.clearCurrentFormDraft = function() {
  if (!confirm("確定要清空目前開案表單上輸入的內容嗎？")) return;
  document.getElementById("proj-name").value = "";
  document.getElementById("task-list-container").innerHTML = "";
  addTaskRow();
};

// ===================================================
// 🌟 專案復原與徹底銷毀實作函式
// ===================================================
window.restoreProject = async (projId) => {
  const p = allProjectsData.find(x => x.id === projId);
  if (!p) return alert("找不到欲復原的專案！");

  if (!confirm(`確定要復原專案【${p.title}】嗎？\n復原後將重新回歸到正常的專案清單與甘特圖中！`)) return;

  try {
    await updateDoc(doc(db, "projects", projId), {
      isDeleted: false,
      restoredAt: new Date().toLocaleString('zh-TW', { hour12: false })
    });
    alert(`🎉 專案【${p.title}】已成功復原！`);
    setProjectFilter('ongoing');
    selectProject(projId);
  } catch (err) {
    alert("復原失敗：" + err.message);
  }
};

window.purgeProjectPermanently = async (projId) => {
  const p = allProjectsData.find(x => x.id === projId);
  if (!p) return alert("找不到欲刪除的專案！");

  if (p.ownerId !== auth.currentUser?.uid && currentUserData.role !== 'admin') {
    return alert("權限不足：只有專案建立者或系統管理員可以徹底抹除專案！");
  }

  if (!confirm(`🚨 警告：這將徹底在雲端抹除專案【${p.title}】！\n抹除後將「永久無法復原」，確定執行嗎？`)) return;

  try {
    await deleteDoc(doc(db, "projects", projId));
    alert(`🗑️ 專案【${p.title}】已永久抹除！`);
    selectedProjectId = 'SUMMARY';
    renderProjects();
  } catch (err) {
    alert("永久刪除失敗：" + err.message);
  }
};

// ===================================================
// 🌟 事件紀錄 (Ad-hoc) 多草稿管理系統
// ===================================================
function getAdHocDraftStorageKey() {
  const uid = auth.currentUser?.uid || "guest";
  return `pms_adhoc_drafts_v1_${uid}`;
}

function getAllAdHocDrafts() {
  const raw = localStorage.getItem(getAdHocDraftStorageKey());
  if (!raw) return [];
  try { return JSON.parse(raw) || []; } catch (e) { return []; }
}

window.checkAdHocDraftStatus = function() {
  const drafts = getAllAdHocDrafts();
  const btnLoad = document.getElementById("btn-load-adhoc-draft");
  const countSpan = document.getElementById("adhoc-draft-count-num");
  if (drafts.length > 0) {
    if (btnLoad) btnLoad.style.display = "inline-block";
    if (countSpan) countSpan.innerText = drafts.length;
  } else {
    if (btnLoad) btnLoad.style.display = "none";
    if (countSpan) countSpan.innerText = "0";
  }
};

window.saveAdHocDraft = function() {
  const title = document.getElementById("adhoc-title")?.value.trim() || "";
  const start = document.getElementById("adhoc-start")?.value || "";
  const estHours = parseInt(document.getElementById("adhoc-est-hours")?.value) || 1;
  let reason = adhocQuill ? adhocQuill.root.innerHTML.trim() : "";
  if (reason === '<p><br></p>') reason = "";

  if (!title) {
    return alert("請先填寫「事項名稱」，以便系統依名稱儲存這份草稿！");
  }

  let drafts = getAllAdHocDrafts();
  const existingIdx = drafts.findIndex(d => d.title === title);

  if (existingIdx >= 0) {
    const isConfirmOverwrite = confirm(`⚠️ 已存在事項名稱為【${title}】的事件草稿（儲存於 ${drafts[existingIdx].savedAt}）。\n\n是否確定要覆蓋此草稿？`);
    if (!isConfirmOverwrite) return;
  }

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const newDraft = {
    id: existingIdx >= 0 ? drafts[existingIdx].id : 'adhoc_draft_' + Date.now(),
    title,
    start,
    estHours,
    reason,
    savedAt: ts
  };

  if (existingIdx >= 0) {
    drafts[existingIdx] = newDraft;
  } else {
    drafts.unshift(newDraft);
  }

  localStorage.setItem(getAdHocDraftStorageKey(), JSON.stringify(drafts));
  window.checkAdHocDraftStatus();
  alert(`💾 事件紀錄草稿【${title}】已成功儲存！共保留 ${drafts.length} 份草稿。`);
};

window.openAdHocDraftListModal = function() {
  const drafts = getAllAdHocDrafts();
  if (drafts.length === 0) return alert("目前沒有已儲存的事件紀錄草稿！");

  const modal = document.getElementById("general-edit-modal");
  const form = document.getElementById("general-edit-form");
  const modalBox = modal.querySelector('.modal-box');
  if (modalBox) {
    modalBox.style.maxWidth = "760px";
    modalBox.style.width = "90vw";
  }

  document.getElementById("general-edit-title").innerText = `📂 選擇要繼續編輯的事件紀錄草稿 (${drafts.length} 份)`;

  const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
    b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
  );
  const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
  if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
    defaultFooter.style.display = "none";
  }

  let tableRows = "";
  drafts.forEach(d => {
    tableRows += `
      <tr style="border-bottom: 1px solid var(--border-light);">
        <td style="padding: 12px 8px; font-weight: bold; color: var(--primary); font-size: inherit;">📝 ${d.title}</td>
        <td style="padding: 12px 8px; color: #334155; font-size: inherit;">${d.start || '未指定日期'}</td>
        <td style="padding: 12px 8px; color: #475569; font-size: inherit;">${d.savedAt}</td>
        <td style="padding: 12px 8px; text-align: center; white-space: nowrap;">
          <button type="button" class="action-btn" style="background:#10b981; color:#fff; border:none; padding:5px 12px; font-weight:bold; margin-right:4px;" onclick="loadSpecificAdHocDraft('${d.id}')">✏️ 載入</button>
          <button type="button" class="action-btn danger" style="padding:5px 10px;" onclick="deleteSpecificAdHocDraft('${d.id}', '${d.title}')">🗑️ 刪除</button>
        </td>
      </tr>
    `;
  });

  form.innerHTML = `
    <div class="table-responsive" style="max-height: 380px; overflow-y: auto;">
      <table style="width: 100%; border-collapse: collapse;">
        <thead>
          <tr style="background: #f8fafc; text-align: left;">
            <th style="width: 40%; padding: 8px;">事項名稱</th>
            <th style="width: 25%; padding: 8px;">預計開始日</th>
            <th style="width: 25%; padding: 8px;">最後儲存時間</th>
            <th style="width: 10%; padding: 8px; text-align: center;">操作</th>
          </tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
    <div style="display: flex; justify-content: flex-end; margin-top: 16px;">
      <button type="button" class="action-btn" onclick="closeGeneralEditModal()" style="padding: 6px 18px;">關閉</button>
    </div>
  `;
  modal.classList.add("active");
};

window.loadSpecificAdHocDraft = function(draftId) {
  const drafts = getAllAdHocDrafts();
  const draft = drafts.find(d => d.id === draftId);
  if (!draft) return alert("找不到此份草稿！");

  if (!confirm(`確定要載入事件草稿【${draft.title}】嗎？這將會替換目前表單輸入的內容。`)) return;

  document.getElementById("adhoc-title").value = draft.title || "";
  document.getElementById("adhoc-start").value = draft.start || "";
  
  const hoursInput = document.getElementById("adhoc-est-hours");
  if (hoursInput) {
    hoursInput.value = draft.estHours || 1;
  }

  if (adhocQuill) {
    adhocQuill.root.innerHTML = draft.reason || "";
  }
  closeGeneralEditModal();
  alert(`✅ 已成功載入事件草稿【${draft.title}】！`);
};

window.deleteSpecificAdHocDraft = function(draftId, title) {
  if (!confirm(`確定要刪除事件草稿【${title}】嗎？`)) return;
  let drafts = getAllAdHocDrafts();
  drafts = drafts.filter(d => d.id !== draftId);
  localStorage.setItem(getAdHocDraftStorageKey(), JSON.stringify(drafts));
  window.checkAdHocDraftStatus();
  if (drafts.length > 0) window.openAdHocDraftListModal();
  else { closeGeneralEditModal(); alert("所有事件紀錄草稿已清空！"); }
};

window.clearCurrentAdHocForm = function() {
  if (!confirm("確定要清空目前事件紀錄表單嗎？")) return;
  document.getElementById("adhoc-title").value = "";
  document.getElementById("adhoc-start").value = "";
  const hoursInput = document.getElementById("adhoc-est-hours");
  if (hoursInput) {
    hoursInput.value = "1";
  }
  if (adhocQuill) adhocQuill.root.innerHTML = "";
};

// ===================================================
// 🌟 工作週報 (Weekly Report) 多草稿管理系統 (完美對接 Quill)
// ===================================================
function getWeeklyDraftStorageKey() {
  const uid = auth.currentUser?.uid || "guest";
  return `pms_weekly_drafts_v1_${uid}`;
}

function getAllWeeklyDrafts() {
  const raw = localStorage.getItem(getWeeklyDraftStorageKey());
  if (!raw) return [];
  try { return JSON.parse(raw) || []; } catch (e) { return []; }
}

window.checkWeeklyDraftStatus = function() {
  const drafts = getAllWeeklyDrafts();
  const btnLoad = document.getElementById("btn-load-weekly-draft");
  const countSpan = document.getElementById("weekly-draft-count-num");
  if (drafts.length > 0) {
    if (btnLoad) btnLoad.style.display = "inline-block";
    if (countSpan) countSpan.innerText = drafts.length;
  } else {
    if (btnLoad) btnLoad.style.display = "none";
    if (countSpan) countSpan.innerText = "0";
  }
};

window.saveWeeklyDraft = function() {
  const dateStr = document.getElementById("rep-date")?.value || "";
  if (!dateStr) return alert("無法取得週報日期！");

  let leaveType = "";
  let leaveReason = "";
  const leaveChecked = document.querySelector('input[name="leave_type"]:checked');
  if (leaveChecked) {
    leaveType = leaveChecked.value;
    if (leaveType === "other") {
      leaveReason = document.getElementById("leave-other-reason")?.value.trim() || "";
    }
  }

  const rows = document.querySelectorAll('.weekly-item-row');
  const items = [];
  rows.forEach(r => {
    const pSel = r.querySelector('.weekly-proj-select');
    const tSel = r.querySelector('.weekly-task-select');
    
    // 🌟 修正：優先從 Quill 實例抓取 HTML 內容，若無則退回舊 textarea
    let content = "";
    if (r._quill) {
      content = r._quill.root.innerHTML.trim();
      if (content === '<p><br></p>') content = "";
    } else {
      content = r.querySelector('.weekly-content')?.value || "";
    }

    if (pSel && pSel.value) {
      items.push({
        projId: pSel.value,
        taskId: tSel ? tSel.value : "",
        content: content
      });
    }
  });

  let drafts = getAllWeeklyDrafts();
  const existingIdx = drafts.findIndex(d => d.dateStr === dateStr);

  if (existingIdx >= 0) {
    const isConfirmOverwrite = confirm(`⚠️ 已存在【${dateStr}】的週報草稿（儲存於 ${drafts[existingIdx].savedAt}）。\n\n是否確定要覆蓋此週報草稿？`);
    if (!isConfirmOverwrite) return;
  }

  const ts = new Date().toLocaleString('zh-TW', { hour12: false });
  const newDraft = {
    id: existingIdx >= 0 ? drafts[existingIdx].id : 'weekly_draft_' + Date.now(),
    dateStr,
    leaveType,
    leaveReason,
    items,
    savedAt: ts
  };

  if (existingIdx >= 0) {
    drafts[existingIdx] = newDraft;
  } else {
    drafts.unshift(newDraft);
  }

  localStorage.setItem(getWeeklyDraftStorageKey(), JSON.stringify(drafts));
  window.checkWeeklyDraftStatus();
  alert(`💾 週報草稿【${dateStr}】已成功儲存！共保留 ${drafts.length} 份草稿。`);
};

window.openWeeklyDraftListModal = function() {
  const drafts = getAllWeeklyDrafts();
  if (drafts.length === 0) return alert("目前沒有已儲存的週報草稿！");

  const modal = document.getElementById("general-edit-modal");
  const form = document.getElementById("general-edit-form");
  const modalBox = modal.querySelector('.modal-box');
  if (modalBox) {
    modalBox.style.maxWidth = "760px";
    modalBox.style.width = "90vw";
  }

  document.getElementById("general-edit-title").innerText = `📂 選擇要繼續編輯的週報草稿 (${drafts.length} 份)`;

  const defaultSaveBtn = Array.from(modal.querySelectorAll("button")).find(b => 
    b.getAttribute("onclick")?.includes("saveGeneralEdit") || b.textContent.includes("儲存修改")
  );
  const defaultFooter = defaultSaveBtn ? defaultSaveBtn.closest("div") : null;
  if (defaultFooter && defaultFooter !== form && !form.contains(defaultFooter)) {
    defaultFooter.style.display = "none";
  }

  let tableRows = "";
  drafts.forEach(d => {
    const itemCount = (d.items || []).length;
    tableRows += `
      <tr style="border-bottom: 1px solid var(--border-light);">
        <td style="padding: 12px 8px; font-weight: bold; color: var(--primary); font-size: inherit;">📋 ${d.dateStr}</td>
        <td style="padding: 12px 8px; color: #334155; font-size: inherit;">${itemCount} 項進度說明 ${d.leaveType ? `(${d.leaveType})` : ''}</td>
        <td style="padding: 12px 8px; color: #475569; font-size: inherit;">${d.savedAt}</td>
        <td style="padding: 12px 8px; text-align: center; white-space: nowrap;">
          <button type="button" class="action-btn" style="background:#10b981; color:#fff; border:none; padding:5px 12px; font-weight:bold; margin-right:4px;" onclick="loadSpecificWeeklyDraft('${d.id}')">✏️ 載入</button>
          <button type="button" class="action-btn danger" style="padding:5px 10px;" onclick="deleteSpecificWeeklyDraft('${d.id}', '${d.dateStr}')">🗑️ 刪除</button>
        </td>
      </tr>
    `;
  });

  form.innerHTML = `
    <div class="table-responsive" style="max-height: 380px; overflow-y: auto;">
      <table style="width: 100%; border-collapse: collapse;">
        <thead>
          <tr style="background: #f8fafc; text-align: left;">
            <th style="width: 35%; padding: 8px;">週報日期</th>
            <th style="width: 25%; padding: 8px;">填寫內容</th>
            <th style="width: 25%; padding: 8px;">最後儲存時間</th>
            <th style="width: 15%; padding: 8px; text-align: center;">操作</th>
          </tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
    <div style="display: flex; justify-content: flex-end; margin-top: 16px;">
      <button type="button" class="action-btn" onclick="closeGeneralEditModal()" style="padding: 6px 18px;">關閉</button>
    </div>
  `;
  modal.classList.add("active");
};

window.loadSpecificWeeklyDraft = function(draftId) {
  const drafts = getAllWeeklyDrafts();
  const draft = drafts.find(d => d.id === draftId);
  if (!draft) return alert("找不到此份草稿！");

  if (!confirm(`確定要載入【${draft.dateStr}】的週報草稿嗎？這將會替換目前表單輸入的內容。`)) return;

  document.querySelectorAll('input[name="leave_type"]').forEach(r => {
    r.checked = (r.value === draft.leaveType);
  });
  const reasonInput = document.getElementById("leave-other-reason");
  if (reasonInput) {
    reasonInput.value = draft.leaveReason || "";
    reasonInput.style.display = (draft.leaveType === "other") ? "block" : "none";
  }

  const container = document.getElementById("weekly-items-container");
  container.innerHTML = "";

  if (Array.isArray(draft.items) && draft.items.length > 0) {
    draft.items.forEach(item => {
      // 呼叫原本的 addWeeklyRow()，會自動建立 Quill 編輯器
      window.addWeeklyRow();
      const lastRow = container.querySelector('.weekly-item-row:last-child');
      if (lastRow) {
        const pSel = lastRow.querySelector('.weekly-proj-select');
        if (pSel) {
          pSel.value = item.projId;
          window.updateWeeklyTaskSelect(pSel);
          const tSel = lastRow.querySelector('.weekly-task-select');
          if (tSel && item.taskId) {
            tSel.value = item.taskId;
          }
        }
        
        // 🌟 修正：將草稿內容正確塞回 Quill 編輯器內
        if (lastRow._quill) {
          lastRow._quill.root.innerHTML = item.content || "";
        } else {
          const contentArea = lastRow.querySelector('.weekly-content');
          if (contentArea) contentArea.value = item.content || "";
        }
      }
    });
  } else {
    window.addWeeklyRow();
  }

  closeGeneralEditModal();
  alert(`✅ 已成功載入【${draft.dateStr}】的週報草稿！`);
};

window.deleteSpecificWeeklyDraft = function(draftId, dateStr) {
  if (!confirm(`確定要刪除週報草稿【${dateStr}】嗎？`)) return;
  let drafts = getAllWeeklyDrafts();
  drafts = drafts.filter(d => d.id !== draftId);
  localStorage.setItem(getWeeklyDraftStorageKey(), JSON.stringify(drafts));
  window.checkWeeklyDraftStatus();
  if (drafts.length > 0) window.openWeeklyDraftListModal();
  else { closeGeneralEditModal(); alert("所有週報草稿已清空！"); }
};

window.clearCurrentWeeklyForm = function() {
  if (!confirm("確定要清空目前週報表單嗎？")) return;
  document.querySelectorAll('input[name="leave_type"]').forEach(r => r.checked = false);
  const reasonInput = document.getElementById("leave-other-reason");
  if (reasonInput) {
    reasonInput.value = "";
    reasonInput.style.display = "none";
  }
  document.getElementById("weekly-items-container").innerHTML = "";
  window.addWeeklyRow();
};

// ==========================================
// 🌟 系統功能索引與 SOP 操作手冊 (單欄垂直清爽版，已移除核心原則區塊)
// ==========================================
window.getFullManualInnerHtml = () => {
  return `
    <!-- 快速章節導覽列 -->
    <div style="display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 12px; border: 1px solid #e2e8f0; background: #f8fafc; border-radius: 6px; margin-bottom: 14px;">
      <button type="button" class="action-btn" style="padding: 4px 10px; font-weight: bold;" onclick="scrollToManualSec('man-sec-1')">一、介面與檢視切換</button>
      <button type="button" class="action-btn" style="padding: 4px 10px; font-weight: bold;" onclick="scrollToManualSec('man-sec-2')">二、開案、模板與草稿</button>
      <button type="button" class="action-btn" style="padding: 4px 10px; font-weight: bold;" onclick="scrollToManualSec('man-sec-3')">三、子專案與簽核流程</button>
      <button type="button" class="action-btn" style="padding: 4px 10px; font-weight: bold;" onclick="scrollToManualSec('man-sec-4')">四、甘特圖與進度回報</button>
      <button type="button" class="action-btn" style="padding: 4px 10px; font-weight: bold;" onclick="scrollToManualSec('man-sec-5')">五、事件紀錄與週報填寫</button>
      <button type="button" class="action-btn" style="padding: 4px 10px; font-weight: bold;" onclick="scrollToManualSec('man-sec-6')">六、通知、行事曆與權限</button>
    </div>

    <!-- 一、系統介面與人員檢視切換 -->
    <div id="man-sec-1" style="margin-bottom: 14px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px;">
      <h3 style="margin: 0 0 8px 0; color: #1d4ed8; border-left: 4px solid #2563eb; padding-left: 8px;">一、系統介面、字體縮放與人員檢視切換</h3>
      <ol style="margin: 0; padding-left: 20px; line-height: 1.65;">
        <li><strong>全域字體縮放（小 / 中 / 大）</strong>：點擊右上角「字體」切換鈕，系統會自動等比放大所有頁面內容、表格與彈跳視窗（設定會自動記憶於瀏覽器）。</li>
        <li><strong>人員檢視切換（主管專用）</strong>：主管級以上帳號可從左側選單依「🏢 部門分類」展開名單，切換檢視下屬的專案進度、事件紀錄與週報（檢視他人時新增表單會自動隱藏）。點擊「回到個人專案」即可切回自己。</li>
        <li><strong>開啟編輯模式（管理員 / 授權人員）</strong>：具備特殊編輯權限者，點擊右上角「✏️ 開啟編輯模式」後，可突破 7 天寬限期限制，直接修改或刪除歷史專案與細項。</li>
      </ol>
    </div>

    <!-- 二、專案建立、快速模板與草稿管理 -->
    <div id="man-sec-2" style="margin-bottom: 14px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px;">
      <h3 style="margin: 0 0 8px 0; color: #1d4ed8; border-left: 4px solid #2563eb; padding-left: 8px;">二、建立主專案、快速模板與草稿功能</h3>
      <ol style="margin: 0; padding-left: 20px; line-height: 1.65;">
        <li><strong>智慧工作日計算</strong>：所有日期欄位皆自動避開週末與台灣國定假日（假日於甘特圖與行事曆中以紅字標示）。輸入「開始日」與「工作天數」，系統自動推算「預計完成日」；新增下一列細項時，預設自動接續上一列的下一個工作日。</li>
        <li><strong>專案模板快速套用</strong>：系統提供 5 組個人專屬模板（可點擊 ✏️ 自訂名稱與細項）。套用時可選擇：
          <ul style="margin: 4px 0;">
            <li><strong>接續時間</strong>：保留模板設定的預設工作天數並依序順延。</li>
            <li><strong>自由時間</strong>：天數統一重設為 1 天，方便自由調整排程。</li>
          </ul>
        </li>
        <li><strong>草稿儲存與還原</strong>：規劃專案到一半時可隨時儲存草稿（支援多份草稿清單與覆蓋更新），下次開啟開案表單時可一鍵載入繼續編輯；正式送出後，該筆對應草稿會自動清除。</li>
        <li><strong>開放瀏覽部門</strong>：開案時勾選的部門同仁，可在「開放瀏覽」分類中唯讀查看專案進度。</li>
      </ol>
    </div>

    <!-- 三、子專案指派、卷宗關卡與跨部門簽核 -->
    <div id="man-sec-3" style="margin-bottom: 14px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px;">
      <h3 style="margin: 0 0 8px 0; color: #1d4ed8; border-left: 4px solid #2563eb; padding-left: 8px;">三、子專案、卷宗簽核與跨部門協作流程</h3>
      <table style="width: 100%; border-collapse: collapse; margin-top: 6px;">
        <thead>
          <tr style="background: #f1f5f9; text-align: left;">
            <th style="padding: 8px; border: 1px solid #cbd5e1; width: 26%;">情境類型</th>
            <th style="padding: 8px; border: 1px solid #cbd5e1;">系統自動處理與審核規則</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding: 8px; border: 1px solid #cbd5e1; font-weight: bold; color: #d97706;">📦 子專案與時間同步</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1;">可將相關任務打包為「📦 子專案」並指定負責人（母列進度依實質細項工期天數加權計算）。規劃時勾選「🔄 時間同步」，追加子細項會直接複製上一筆的起訖日期。</td>
          </tr>
          <tr>
            <td style="padding: 8px; border: 1px solid #cbd5e1; font-weight: bold; color: #dc2626;">📑 卷宗人員（簽核送審）</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1;">若子專案指派給具備「卷宗」身分之同仁（如採購部窗口），系統自動於第一列插入「<strong>簽核送審</strong>」。當該關卡完成 100% 時，後續細項自動從次一工作日重新起算，並開放採購人員 <strong>15 天</strong>細項調整期（同部門採購同仁亦可唯讀共享檢視）。</td>
          </tr>
          <tr>
            <td style="padding: 8px; border: 1px solid #cbd5e1; font-weight: bold; color: #2563eb;">👥 跨部門協作簽核</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1;">只要勾選「需要簽核」或子專案指派給「不同部門」人員，專案送出後即進入「⏳ 簽核中」並發信通知最高主管。主管可選擇「同意指派 / 全部同意」、「重新指派」、「承接」或「退回（開案者修改後可點 🔄 重新送審）」。</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 四、甘特圖操作、進度更新與暫停/回收筒 -->
    <div id="man-sec-4" style="margin-bottom: 14px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px;">
      <h3 style="margin: 0 0 8px 0; color: #1d4ed8; border-left: 4px solid #2563eb; padding-left: 8px;">四、專案進度更新、甘特圖操作與暫停/回收筒</h3>
      <ol style="margin: 0; padding-left: 20px; line-height: 1.65;">
        <li><strong>KPI 狀態篩選與年份/關鍵字搜尋</strong>：上方卡片可一鍵切換「未完成」、「已完成」、「Delay」、「開放瀏覽」、「簽核中」與「🗑️ 回收筒」，並支援依年份及專案/細項關鍵字即時篩選。</li>
        <li><strong>長名稱捲軸與滑鼠中鍵平移</strong>：
          <ul style="margin: 4px 0;">
            <li>當專案或任務細項字數超過欄位寬度時，表頭下方會自動出現 <strong>50% 半透明水平捲軸</strong>，拖動可整排同步平移。</li>
            <li>將滑鼠移至單一過長名稱或右側甘特圖任意位置，<strong>按住滑鼠滾輪（中鍵）往右移動</strong>，畫面即會順暢向右捲動（放開中鍵停止）。</li>
          </ul>
        </li>
        <li><strong>進度 % 數更新與防倒退規則</strong>：輸入框支援鍵盤上下鍵與滾輪微調（0% 與 100% 循環切換）。一般人員進度僅可遞增（不可低於已存檔進度），達 <strong>100%</strong> 即結案鎖定；若已超過預計完成日才結案，系統將強制要求填寫 Delay 原因。</li>
        <li><strong>編輯寬限期與歷史備註修改</strong>：一般專案與細項建立後享有 <strong>7 天自由編輯期</strong>（可調整日期、順序或刪除）；進度更新備註在送出後 <strong>2 天內</strong>可點擊「✏️ 修改」。</li>
        <li><strong>專案暫停 / 恢復與回收筒</strong>：遇外部因素無法推進可點「⏸️ 申請暫停」，經主管核准後甘特圖會繪製紅色暫停區間線；申請「▶️ 恢復執行」核准後，未完成任務時程將依實際暫停工作天數自動向後遞延。刪除專案會先移入「🗑️ 回收筒」，隨時可一鍵復原。</li>
      </ol>
    </div>

    <!-- 五、事件紀錄與週報填寫規範 -->
    <div id="man-sec-5" style="margin-bottom: 14px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px;">
      <h3 style="margin: 0 0 8px 0; color: #1d4ed8; border-left: 4px solid #2563eb; padding-left: 8px;">五、事件紀錄與工作週報填寫規範</h3>
      <ol style="margin: 0; padding-left: 20px; line-height: 1.65;">
        <li><strong>事件紀錄（臨時交辦 / 突發狀況）</strong>：支援富文本格式（粗體、底線、文字顏色與底色標記）及草稿暫存。系統依「預計工時（每天 8 小時換算）」自動推算期限，逾期未點「完成」將顯示紅色 Delay 標籤。</li>
        <li><strong>週報填寫與項目鎖定機制</strong>：
          <ul style="margin: 4px 0;">
            <li><strong>可選範圍</strong>：進度 <strong>0% ~ 99%</strong> 的進行中細項、尚未結案的事件紀錄，以及「📌 其他」皆可選取回報（選擇事件紀錄會自動帶入事件說明）。</li>
            <li><strong>送出即鎖定 / 刪除即解鎖</strong>：當細項或事件已達 <strong>100% 完成</strong>並於週報送出後，系統會立即鎖定該項目避免重複提報；若該週報後續被刪除（包含主管已閱後協助刪除），鎖定狀態會即時解除，恢復為可再次選擇。</li>
            <li><strong>平日提交提醒</strong>：週一至週四（非國定假日且隔日非休假日）提前提交週報時，需於右側勾選「請假」或填寫「其他」理由。</li>
            <li><strong>週報修改與主管簽閱</strong>：送出後 <strong>2 天內</strong>且任一主管尚未點選「已閱 (Noted)」前，本人可自行編輯或刪除；主管瀏覽報告時可點擊「✔️ 主管已閱 / 最高主管已閱」完成審閱。</li>
          </ul>
        </li>
      </ol>
    </div>

    <!-- 六、系統通知、個人行事曆與組織架構 -->
    <div id="man-sec-6" style="margin-bottom: 4px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px;">
      <h3 style="margin: 0 0 8px 0; color: #1d4ed8; border-left: 4px solid #2563eb; padding-left: 8px;">六、系統通知、個人行事曆與組織架構管理</h3>
      <ol style="margin: 0; padding-left: 20px; line-height: 1.65;">
        <li><strong>系統通知中心</strong>：左側紅點數字即時提示待處理事項（包含「子專案指派同意/拒絕」、「暫停/恢復與跨部門協作簽核」、「系統通知知悉」），下方同步保留完整歷史審核軌跡。</li>
        <li><strong>個人行事曆</strong>：點擊任一日期可新增個人待辦事項（支援自訂文字顏色與完成勾選），國定假日與週末自動以淡紅底色標示。</li>
        <li><strong>組織架構管理（管理員專用）</strong>：支援「組織架構圖」與「人員清單」雙模式檢視，可動態新增公司部門、建立帳號、設定直屬主管層級、勾選「開放編輯權限」或「卷宗人員」，並提供一鍵發送重設密碼信與舊資料救援功能。</li>
      </ol>
    </div>
  `;
};

window.initManualModalUI = () => {
  const existingBox = document.getElementById("system-manual-box");
  if (existingBox) {
    // 找出頂部標題列與底部按鈕列
    const children = Array.from(existingBox.children);
    const header = children[0];
    const footer = children[children.length - 1];

    // 🌟 1. 移除中間所有舊的殘留區塊（包含原本橫向 flex 的容器與「核心原則」區塊）
    children.forEach(el => {
      if (el !== header && el !== footer) {
        el.remove();
      }
    });

    // 🌟 2. 建立全新的「單一垂直區塊 (display: block)」插入在 header 與 footer 中間
    const cleanBody = document.createElement("div");
    cleanBody.id = "system-manual-content";
    cleanBody.style.cssText = "display: block !important; overflow-y: auto; max-height: 68vh; padding: 14px 18px; text-align: left; width: 100%; box-sizing: border-box;";
    cleanBody.innerHTML = window.getFullManualInnerHtml();

    existingBox.insertBefore(cleanBody, footer);
    return;
  }

  // 若 HTML 中完全沒有，則動態建立整組彈窗
  if (!document.getElementById("system-manual-modal")) {
    const modal = document.createElement("div");
    modal.id = "system-manual-modal";
    modal.className = "modal-overlay";
    modal.innerHTML = `
      <div id="system-manual-box" class="modal-box" style="width: min(85vw, 960px); max-width: 960px; max-height: 86vh; display: flex; flex-direction: column; overflow: hidden;">
        <div class="modal-header" style="flex-shrink: 0;">
          <span style="font-weight: 800; color: var(--primary);">📘 專案管理進度追蹤系統 (PMS) 功能索引與 SOP 手冊</span>
          <button class="btn-close" onclick="closeManualModal()">×</button>
        </div>
        <div id="system-manual-content" style="display: block !important; overflow-y: auto; padding: 14px 18px; max-height: 68vh; flex: 1; text-align: left;">
          ${window.getFullManualInnerHtml()}
        </div>
        <div class="modal-actions" style="flex-shrink: 0; justify-content: flex-end;">
          <button type="button" class="btn-primary" style="max-width: 130px;" onclick="closeManualModal()">關閉手冊 (ESC)</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  }
};

window.scrollToManualSec = (secId) => {
  const target = document.getElementById(secId);
  const container = document.getElementById("system-manual-content");
  if (target && container) {
    container.scrollTo({
      top: target.offsetTop - container.offsetTop - 8,
      behavior: 'smooth'
    });
  }
};

// 確保頁面載入完成後立即執行注入
setTimeout(() => {
  if (typeof window.initManualModalUI === 'function') window.initManualModalUI();
}, 300);
