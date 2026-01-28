const state = {
  mode: "unknown",
  user: null,
  history: [],
};

const authScreen = document.getElementById("auth-screen");
const appScreen = document.getElementById("app-screen");

const guestButton = document.getElementById("guest-button");

const signupEmail = document.getElementById("signup-email");
const signupSend = document.getElementById("signup-send");
const signupOtpBlock = document.getElementById("signup-otp-block");
const signupOtp = document.getElementById("signup-otp");
const signupVerify = document.getElementById("signup-verify");
const signupHelper = document.getElementById("signup-helper");

const loginEmail = document.getElementById("login-email");
const loginSend = document.getElementById("login-send");
const loginOtpBlock = document.getElementById("login-otp-block");
const loginOtp = document.getElementById("login-otp");
const loginVerify = document.getElementById("login-verify");
const loginHelper = document.getElementById("login-helper");

const sessionLabel = document.getElementById("session-label");
const sessionSubtext = document.getElementById("session-subtext");
const logoutButton = document.getElementById("logout-button");

const display = document.getElementById("display");
const clearDisplay = document.getElementById("clear-display");
const calcMessage = document.getElementById("calc-message");
const historyList = document.getElementById("history-list");

const buttonGrid = document.querySelector(".button-grid");

function setHelper(element, message, isError) {
  element.textContent = message;
  element.classList.toggle("error", Boolean(isError));
}

function setCalcMessage(message, isError) {
  calcMessage.textContent = message;
  calcMessage.classList.toggle("error", Boolean(isError));
}

function showAuthScreen() {
  authScreen.classList.remove("hidden");
  appScreen.classList.add("hidden");
}

function showAppScreen() {
  authScreen.classList.add("hidden");
  appScreen.classList.remove("hidden");
  updateSessionLabels();
  renderHistory();
}

function updateSessionLabels() {
  if (state.mode === "guest") {
    sessionLabel.textContent = "Guest mode";
    sessionSubtext.textContent = "Calculations are saved locally only.";
    logoutButton.textContent = "Exit guest";
  } else if (state.mode === "authenticated") {
    sessionLabel.textContent = `Signed in as ${state.user.email}`;
    sessionSubtext.textContent = "History is stored on your account.";
    logoutButton.textContent = "Log out";
  }
}

function renderHistory() {
  historyList.innerHTML = "";
  if (!state.history.length) {
    const empty = document.createElement("li");
    empty.textContent = "No calculations yet.";
    historyList.appendChild(empty);
    return;
  }
  state.history.forEach((entry) => {
    const item = document.createElement("li");
    item.textContent = `${entry.expression} = ${entry.result}`;
    historyList.appendChild(item);
  });
}

function loadGuestHistory() {
  try {
    const stored = JSON.parse(localStorage.getItem("guestHistory"));
    return Array.isArray(stored) ? stored : [];
  } catch (err) {
    return [];
  }
}

function saveGuestHistory(history) {
  localStorage.setItem("guestHistory", JSON.stringify(history));
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch (err) {
    data = {};
  }
  if (!response.ok) {
    const message = data.error || "Request failed.";
    throw new Error(message);
  }
  return data;
}

async function requestOtp({ email, purpose, helper, otpBlock }) {
  if (!email) {
    setHelper(helper, "Enter your email address.", true);
    return;
  }
  setHelper(helper, "Sending OTP...", false);
  try {
    const data = await apiRequest("/api/auth/request-otp", {
      method: "POST",
      body: JSON.stringify({ email, purpose }),
    });
    const message = data.devOtp
      ? `OTP sent. Dev OTP: ${data.devOtp}`
      : "OTP sent. Check your email.";
    setHelper(helper, message, false);
    otpBlock.classList.remove("hidden");
  } catch (err) {
    setHelper(helper, err.message, true);
  }
}

async function verifyOtp({ email, otp, purpose, helper }) {
  if (!email) {
    setHelper(helper, "Enter your email address.", true);
    return;
  }
  if (!otp) {
    setHelper(helper, "Enter the OTP from your email.", true);
    return;
  }
  setHelper(helper, "Verifying OTP...", false);
  try {
    const data = await apiRequest("/api/auth/verify-otp", {
      method: "POST",
      body: JSON.stringify({ email, otp, purpose }),
    });
    state.mode = "authenticated";
    state.user = data.user;
    localStorage.removeItem("guestMode");
    state.history = [];
    const historyData = await apiRequest("/api/history");
    state.history = historyData.history || [];
    display.value = "";
    setCalcMessage("", false);
    showAppScreen();
  } catch (err) {
    setHelper(helper, err.message, true);
  }
}

async function checkSession() {
  try {
    const data = await apiRequest("/api/auth/me");
    if (data.user) {
      state.mode = "authenticated";
      state.user = data.user;
      const historyData = await apiRequest("/api/history");
      state.history = historyData.history || [];
      showAppScreen();
      return true;
    }
  } catch (err) {
    setHelper(loginHelper, err.message, true);
  }
  return false;
}

function enterGuestMode() {
  state.mode = "guest";
  state.user = null;
  localStorage.setItem("guestMode", "true");
  state.history = loadGuestHistory();
  display.value = "";
  setCalcMessage("", false);
  showAppScreen();
}

async function exitSession() {
  if (state.mode === "authenticated") {
    try {
      await apiRequest("/api/auth/logout", { method: "POST" });
    } catch (err) {
      setHelper(loginHelper, err.message, true);
    }
  }
  state.mode = "unknown";
  state.user = null;
  state.history = [];
  localStorage.removeItem("guestMode");
  display.value = "";
  setCalcMessage("", false);
  showAuthScreen();
}

function appendToDisplay(value) {
  display.value = `${display.value}${value}`;
  setCalcMessage("", false);
}

function backspaceDisplay() {
  display.value = display.value.slice(0, -1);
  setCalcMessage("", false);
}

async function submitExpression() {
  const expression = display.value.trim();
  if (!expression) {
    setCalcMessage("Enter an expression first.", true);
    return;
  }
  setCalcMessage("Calculating...", false);
  try {
    const data = await apiRequest("/api/calc", {
      method: "POST",
      body: JSON.stringify({ expression }),
    });
    display.value = data.result;
    if (state.mode === "authenticated") {
      state.history = data.history || [];
    } else {
      const entry = { expression, result: data.result };
      state.history = [entry, ...state.history].slice(0, 5);
      saveGuestHistory(state.history);
    }
    renderHistory();
    setCalcMessage("", false);
  } catch (err) {
    setCalcMessage(err.message, true);
  }
}

guestButton.addEventListener("click", enterGuestMode);

signupSend.addEventListener("click", () => {
  requestOtp({
    email: signupEmail.value.trim(),
    purpose: "signup",
    helper: signupHelper,
    otpBlock: signupOtpBlock,
  });
});

signupVerify.addEventListener("click", () => {
  verifyOtp({
    email: signupEmail.value.trim(),
    otp: signupOtp.value.trim(),
    purpose: "signup",
    helper: signupHelper,
  });
});

loginSend.addEventListener("click", () => {
  requestOtp({
    email: loginEmail.value.trim(),
    purpose: "login",
    helper: loginHelper,
    otpBlock: loginOtpBlock,
  });
});

loginVerify.addEventListener("click", () => {
  verifyOtp({
    email: loginEmail.value.trim(),
    otp: loginOtp.value.trim(),
    purpose: "login",
    helper: loginHelper,
  });
});

logoutButton.addEventListener("click", exitSession);

clearDisplay.addEventListener("click", () => {
  display.value = "";
  setCalcMessage("", false);
});

buttonGrid.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) {
    return;
  }
  const value = button.dataset.value;
  const action = button.dataset.action;
  if (value) {
    appendToDisplay(value);
  } else if (action === "back") {
    backspaceDisplay();
  } else if (action === "equals") {
    submitExpression();
  }
});

document.addEventListener("keydown", (event) => {
  if (appScreen.classList.contains("hidden")) {
    return;
  }
  if (document.activeElement && document.activeElement.tagName === "INPUT") {
    return;
  }
  const allowed = "0123456789+-*/().";
  if (allowed.includes(event.key)) {
    appendToDisplay(event.key);
  } else if (event.key === "Enter") {
    submitExpression();
  } else if (event.key === "Backspace") {
    backspaceDisplay();
  }
});

checkSession().then((hasSession) => {
  if (!hasSession) {
    if (localStorage.getItem("guestMode") === "true") {
      enterGuestMode();
    } else {
      showAuthScreen();
    }
  }
});
