/* ==========================================================================
   StudyFlow — app.js
   Modern, Colourful & Friendly Student Productivity System
   ========================================================================== */

// ============================
// STATE & USER AUTHENTICATION
// ============================
let currentUser = null;
let authToken = localStorage.getItem('studyflow_auth_token') ||
  sessionStorage.getItem('studyflow_auth_token') ||
  null;
let googleSignInReady = false;

// Determine API base URL (works seamlessly whether hosted on Node server or opened via file://)
// Only well-known static-server ports (VS Code Live Server, Vite, etc.) are treated as "frontend only".
// If StudyFlow's own Node server runs on another port (PORT=... in .env), API calls stay same-origin.
const STATIC_DEV_PORTS = ['5500', '5501', '5502', '5503', '5173', '4173'];
const isLocalStaticHost = ['localhost', '127.0.0.1'].includes(window.location.hostname) &&
  STATIC_DEV_PORTS.includes(window.location.port);
const API_BASE = window.STUDYFLOW_API_BASE ||
  (window.location.protocol === 'file:' || isLocalStaticHost ? 'http://localhost:3000' : '');

let state = {
  profile: null,
  goals: [],
  tasks: [],
  sessions: [],
  reminders: [],
  streak: 0,
  lastActiveDate: null,
  currentFilter: 'all',
  currentPlannerTab: 'day',
};

function defaultState() {
  return {
    profile: null,
    goals: [],
    tasks: [],
    sessions: [],
    reminders: [],
    streak: 0,
    lastActiveDate: null,
    currentFilter: 'all',
    currentPlannerTab: 'day',
  };
}

// Local calendar date as YYYY-MM-DD. (toISOString() uses UTC, which is the
// wrong day for IST between 12:00 AM and 5:30 AM.)
function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Remove everything that identifies the current login from this browser.
function clearLocalSession() {
  authToken = null;
  currentUser = null;
  ['studyflow_auth_token', 'studyflow_current_user', 'studyflow_state'].forEach(key => {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  });
}

function persistAuthSession(token, user, remember = true) {
  const activeStorage = remember ? localStorage : sessionStorage;
  const inactiveStorage = remember ? sessionStorage : localStorage;
  inactiveStorage.removeItem('studyflow_auth_token');
  inactiveStorage.removeItem('studyflow_current_user');
  activeStorage.setItem('studyflow_auth_token', token);
  activeStorage.setItem('studyflow_current_user', JSON.stringify(user));
}

// API caller
async function apiFetch(endpoint, options = {}) {
  const url = (endpoint.startsWith('http') ? endpoint : `${API_BASE}${endpoint}`);
  const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const usesSameOriginApi = !endpoint.startsWith('http') &&
    (!API_BASE || url.startsWith(window.location.origin));
  const fallbackUrl = isLocalHost &&
    window.location.port !== '3000' &&
    usesSameOriginApi
    ? `http://localhost:3000${endpoint}`
    : null;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }

  const request = targetUrl => fetch(targetUrl, {
    ...options,
    headers
  });
  let response;
  try {
    response = await request(url);
  } catch (error) {
    if (!fallbackUrl) {
      throw new Error(`Could not connect to StudyFlow at ${new URL(url, window.location.href).origin}. Start the backend with “npm start” (run “npm run doctor” if it still fails), then open http://localhost:3000.`);
    }
    try {
      response = await request(fallbackUrl);
    } catch (fallbackError) {
      throw new Error('Could not connect to StudyFlow. Start the backend with “npm start” and try again.');
    }
  }

  let data = await response.json().catch(() => ({}));
  const isMissingLocalApi = [404, 405, 501].includes(response.status);
  if (!response.ok && isMissingLocalApi && fallbackUrl && fallbackUrl !== url) {
    try {
      response = await request(fallbackUrl);
      data = await response.json().catch(() => ({}));
    } catch (error) {
      throw new Error('Could not connect to StudyFlow. Start the backend with “npm start” and try again.');
    }
  }
  if (!response.ok) {
    const message = data.error || (response.status === 404
      ? 'StudyFlow’s API route was not found. On this computer, start the backend with “npm start” and open http://localhost:3000. When hosted, deploy the api/ folder with the app.'
      : `Request failed with status ${response.status}`);
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

// ============================
// INITIALIZATION
// ============================
document.addEventListener('DOMContentLoaded', async () => {
  await loadState();
  setTodayDate();
  setGreeting();
  setDailyQuote();
  buildWeekGrid();
  buildMonthCalendar();
  updateStreak();
  initSplashHeroText();
  initializeGoogleSignIn();

  const resetParams = new URLSearchParams(window.location.search);
  const resetToken = resetParams.get('reset_token');
  const resetEmail = resetParams.get('email');
  const initialHash = window.location.hash.replace(/^#\/?/, '').trim();

  // If user is authenticated, open the application to their requested hash or dashboard
  if (currentUser && state.profile) {
    const targetPage = (initialHash && initialHash !== 'landing') ? initialHash : 'dashboard';
    goToApp({ page: targetPage, historyMode: 'replace' });
  } else {
    history.replaceState({ studyflow: true, page: 'landing' }, '', '#/landing');
    updateSplashNav();
  }

  if (resetToken && resetEmail) {
    openAuthModal('login');
    showResetPasswordForm(resetEmail, resetToken);
  }

  // Request notification permission if available
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }

  // Check reminders every minute
  setInterval(checkReminders, 60000);
  checkReminders();
});

function initSplashHeroText() {
  const target = document.getElementById('splash-hero-text');
  if (!target || typeof window.ItalicSweepScrollText !== 'function') return;

  new window.ItalicSweepScrollText(target, {
    text: "Plan your studies with\n*confidence* & *clarity*.",
    autoPlay: 7,
    height: "210px",
    align: "center",
    fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  });
}

// ============================
// PERSISTENCE (Server DB + local cache)
// ============================
let syncTimer = null;

function syncToServer({ keepalive = false } = {}) {
  syncTimer = null;
  if (!currentUser || !authToken) return;
  apiFetch('/api/user/data', {
    method: 'PUT',
    keepalive,
    body: JSON.stringify(state)
  }).catch(err => {
    if (err.status === 401) {
      // Login expired: stop pretending to be logged in
      clearLocalSession();
      alert('Your session has expired. Please log in again.');
      window.location.reload();
      return;
    }
    // Server may be offline; changes remain safely stored locally
    console.log('Background sync to server waiting for connection:', err.message);
  });
}

function saveState() {
  if (currentUser) localStorage.setItem('studyflow_state', JSON.stringify(state));

  if (currentUser && authToken) {
    // Debounce: many quick edits become one request, and requests can't arrive out of order
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncToServer, 500);
  }
}

// Don't lose the last edit if the tab is closed during the debounce window
window.addEventListener('pagehide', () => {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncToServer({ keepalive: true });
  }
});

async function loadState() {
  authToken = localStorage.getItem('studyflow_auth_token') ||
    sessionStorage.getItem('studyflow_auth_token') ||
    null;

  // Try authenticating with backend server first
  if (authToken) {
    try {
      const res = await apiFetch('/api/user/me', { method: 'GET' });
      if (res && res.user) {
        currentUser = res.user;
        if (res.data) {
          state = { ...state, ...res.data };
          if (res.data.profile) state.profile = res.data.profile;
        }
        updateSplashNav();
        return;
      }
    } catch (e) {
      if (e.status === 401) {
        // Token rejected by the server: forget it completely
        clearLocalSession();
        state = defaultState();
        updateSplashNav();
        return;
      }
      console.log('Backend unavailable; loading cached session:', e.message);
    }
  }

  const savedUser = localStorage.getItem('studyflow_current_user') ||
    sessionStorage.getItem('studyflow_current_user');
  if (savedUser) {
    try {
      currentUser = JSON.parse(savedUser);
    } catch (error) {
      console.error('Unable to load cached user:', error);
    }
  }

  // Only trust the offline cache when it belongs to a signed-in user
  const saved = currentUser ? localStorage.getItem('studyflow_state') : null;
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === 'object') {
        state = { ...state, ...parsed };
      }
    } catch (error) {
      console.error('Unable to load cached study data:', error);
    }
  }

  updateSplashNav();
}

function updateSplashNav() {
  const guestNav = document.getElementById('splash-nav-guest');
  const userNav = document.getElementById('splash-nav-user');
  const greetingEl = document.getElementById('nav-user-greeting');

  if (currentUser && state.profile) {
    if (guestNav) guestNav.classList.add('hidden');
    if (userNav) userNav.classList.remove('hidden');
    if (greetingEl) {
      const firstName = state.profile.name ? state.profile.name.split(' ')[0] : 'Dashboard';
      greetingEl.textContent = `Go to Dashboard (${firstName})`;
    }
  } else {
    if (guestNav) guestNav.classList.remove('hidden');
    if (userNav) userNav.classList.add('hidden');
  }
}

// ==========================================================================
// AUTHENTICATION & LOGIN / LOGOUT (Perfect Tabbed & Backend Integration)
// ==========================================================================

function openAuthModal(tab = 'login') {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  switchAuthTab(tab);
  hideAuthAlert();
}

// Backwards-compatible alias for any callers
function openLoginModal(tab) {
  openAuthModal(tab || 'login');
}

function switchAuthTab(tab) {
  const isLogin = (tab === 'login');
  const title = document.getElementById('auth-modal-title');
  const btnLogin = document.getElementById('tab-btn-login');
  const btnRegister = document.getElementById('tab-btn-register');
  const paneLogin = document.getElementById('auth-pane-login');
  const paneRegister = document.getElementById('auth-pane-register');

  showAuthScreen('auth');
  if (title) {
    title.textContent = isLogin ? 'Welcome back to StudyFlow' : 'Create your StudyFlow Account';
  }
  const subtitle = document.getElementById('auth-modal-subtitle');
  if (subtitle) {
    subtitle.textContent = isLogin
      ? 'Sign in to continue your study plan.'
      : 'Create an account to save your study plan.';
  }

  if (btnLogin) btnLogin.classList.toggle('active', isLogin);
  if (btnRegister) btnRegister.classList.toggle('active', !isLogin);
  if (paneLogin) paneLogin.classList.toggle('active', isLogin);
  if (paneRegister) paneRegister.classList.toggle('active', !isLogin);
  renderGoogleSignInButton(isLogin ? 'login' : 'register');

  hideAuthAlert();

  setTimeout(() => {
    if (isLogin) {
      document.getElementById('login-email')?.focus();
    } else {
      document.getElementById('register-name')?.focus();
    }
  }, 100);
}

function showAuthScreen(screen) {
  const regularAuth = screen === 'auth';
  document.querySelector('.auth-tabs')?.classList.toggle('hidden', !regularAuth);
  document.getElementById('auth-pane-login')?.classList.toggle('hidden', !regularAuth);
  document.getElementById('auth-pane-register')?.classList.toggle('hidden', !regularAuth);
  document.getElementById('forgot-password-form')?.classList.toggle('hidden', screen !== 'forgot');
  document.getElementById('reset-password-form')?.classList.toggle('hidden', screen !== 'reset');
  hideAuthAlert();
}

function openForgotPassword() {
  const title = document.getElementById('auth-modal-title');
  const subtitle = document.getElementById('auth-modal-subtitle');
  showAuthScreen('forgot');
  if (title) title.textContent = 'Reset your password';
  if (subtitle) subtitle.textContent = 'We’ll send a secure reset link to your email.';
  const loginEmail = document.getElementById('login-email')?.value.trim();
  const forgotEmail = document.getElementById('forgot-password-email');
  if (forgotEmail && loginEmail) forgotEmail.value = loginEmail;
  forgotEmail?.focus();
}

let pendingPasswordReset = null;

function showResetPasswordForm(email, token) {
  pendingPasswordReset = { email, token };
  const title = document.getElementById('auth-modal-title');
  const subtitle = document.getElementById('auth-modal-subtitle');
  showAuthScreen('reset');
  if (title) title.textContent = 'Choose a new password';
  if (subtitle) subtitle.textContent = `Resetting password for ${email}`;
  document.getElementById('reset-password')?.focus();
}

function showAuthAlert(msg, isSuccess = false) {
  const alertEl = document.getElementById('auth-alert');
  if (!alertEl) return;
  alertEl.textContent = msg;
  alertEl.className = 'auth-alert ' + (isSuccess ? 'auth-alert-success' : 'auth-alert-error');
  alertEl.classList.remove('hidden');
}

function hideAuthAlert() {
  const alertEl = document.getElementById('auth-alert');
  if (alertEl) alertEl.classList.add('hidden');
}

function togglePasswordVisibility(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isPassword = input.type === 'password';
  input.type = isPassword ? 'text' : 'password';
  const icon = btn.querySelector('i');
  if (icon) {
    icon.className = isPassword ? 'fa fa-eye-slash' : 'fa fa-eye';
  }
}

// 1. Email Login
async function submitEmailLogin() {
  const emailInput = document.getElementById('login-email');
  const passInput = document.getElementById('login-password');
  const email = emailInput ? emailInput.value.trim() : '';
  const password = passInput ? passInput.value : '';

  if (!email || !password) {
    showAuthAlert('Please enter both your email address and password.');
    return;
  }

  hideAuthAlert();
  const submitBtn = document.getElementById('btn-submit-login');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa fa-spinner fa-spin"></i> <span>Logging in...</span>';
  }

  try {
    const result = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    });

    authToken = result.token;
    currentUser = result.user;
    persistAuthSession(
      authToken,
      currentUser,
      document.getElementById('login-remember')?.checked !== false
    );

    state = { ...defaultState(), ...(result.data || result.user?.data || {}) };

    if (!state.profile) {
      state.profile = {
        name: currentUser.name,
        email: currentUser.email,
        type: currentUser.type || 'college',
        institution: currentUser.institution || '',
        class: '',
        semester: '',
        dept: '',
        goalText: '',
        dailyHours: 5
      };
    }

    saveState();
    closeModal('auth-modal');
    goToApp();
    showToast(`Welcome back, ${escHtml(currentUser.name)}!`);
  } catch (err) {
    showAuthAlert(err.message || 'Login failed. Please verify your credentials.');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i class="fa fa-right-to-bracket"></i> <span>Log In</span>';
    }
  }
}

// 2. Email Register (Create Account)
async function submitEmailRegister() {
  const nameInput = document.getElementById('register-name');
  const emailInput = document.getElementById('register-email');
  const passInput = document.getElementById('register-password');
  const typeInput = document.getElementById('register-type');
  const instInput = document.getElementById('register-inst');

  const name = nameInput ? nameInput.value.trim() : '';
  const email = emailInput ? emailInput.value.trim() : '';
  const password = passInput ? passInput.value : '';
  const type = typeInput ? typeInput.value : 'college';
  const institution = instInput ? instInput.value.trim() : '';

  if (!name) {
    showAuthAlert('Please enter your full name.');
    nameInput?.focus();
    return;
  }
  if (!email || !email.includes('@')) {
    showAuthAlert('Please enter a valid email address.');
    emailInput?.focus();
    return;
  }
  if (!password || password.length < 6) {
    showAuthAlert('Password must be at least 6 characters long.');
    passInput?.focus();
    return;
  }

  hideAuthAlert();
  const submitBtn = document.getElementById('btn-submit-register');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa fa-spinner fa-spin"></i> <span>Creating account...</span>';
  }

  try {
    const result = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password, type, institution })
    });

    authToken = result.token;
    currentUser = result.user;
    persistAuthSession(authToken, currentUser);

    state = { ...defaultState(), ...(result.data || result.user?.data || {}) };

    if (!state.profile) {
      state.profile = {
        name,
        email,
        type,
        institution,
        class: '',
        semester: '',
        dept: '',
        goalText: '',
        dailyHours: 5
      };
    }

    saveState();
    closeModal('auth-modal');
    goToApp();
    showToast(`Account created! Welcome to StudyFlow, ${escHtml(name)}!`);
  } catch (err) {
    showAuthAlert(err.message || 'Unable to create account. Please try again.');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i class="fa fa-user-plus"></i> <span>Create Account</span>';
    }
  }
}

async function submitForgotPassword() {
  const email = document.getElementById('forgot-password-email')?.value.trim() || '';
  const submitBtn = document.getElementById('btn-submit-forgot-password');
  if (!email) {
    showAuthAlert('Please enter your email address.');
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa fa-spinner fa-spin"></i> <span>Sending...</span>';
  }
  try {
    const result = await apiFetch('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
    showAuthAlert(result.message, true);
  } catch (error) {
    showAuthAlert(error.message || 'Unable to send a reset link. Please try again.');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<span>Send reset link</span>';
    }
  }
}

async function submitResetPassword() {
  const password = document.getElementById('reset-password')?.value || '';
  const confirmation = document.getElementById('reset-password-confirm')?.value || '';
  const submitBtn = document.getElementById('btn-submit-reset-password');
  if (!pendingPasswordReset) {
    showAuthAlert('This reset link is invalid. Request a new one.');
    return;
  }
  if (password.length < 6) {
    showAuthAlert('Password must be at least 6 characters long.');
    return;
  }
  if (password !== confirmation) {
    showAuthAlert('The passwords do not match.');
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa fa-spinner fa-spin"></i> <span>Updating...</span>';
  }
  try {
    const resetEmail = pendingPasswordReset.email;
    await apiFetch('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        email: resetEmail,
        token: pendingPasswordReset.token,
        password
      })
    });
    pendingPasswordReset = null;
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('reset_token');
    cleanUrl.searchParams.delete('email');
    history.replaceState(history.state, '', cleanUrl.pathname + cleanUrl.hash);
    document.getElementById('login-email').value = resetEmail;
    document.getElementById('reset-password').value = '';
    document.getElementById('reset-password-confirm').value = '';
    switchAuthTab('login');
    showAuthAlert('Your password has been updated. Please log in with your new password.', true);
  } catch (error) {
    showAuthAlert(error.message || 'Unable to reset your password. Request a new link.');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<span>Set new password</span>';
    }
  }
}

// 3. Google Sign-In / Sign-Up
async function initializeGoogleSignIn() {
  ['google-signin-login', 'google-signin-register'].forEach(id => {
    const container = document.getElementById(id);
    if (container) container.replaceChildren();
  });

  try {
    const config = await apiFetch('/api/config', { method: 'GET' });
    if (!config.googleClientId) {
      setGoogleSignInMessage('Google sign-in is not configured. Please use email and password.');
      return;
    }

    await waitForGoogleIdentityServices();
    setupGoogleSignIn(config.googleClientId);
  } catch (error) {
    console.error('Google sign-in setup failed:', error);
    setGoogleSignInMessage('Google sign-in is temporarily unavailable. Please use email and password.');
  }
}

async function waitForGoogleIdentityServices(attempts = 20) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (window.google?.accounts?.id) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Google Identity Services could not be loaded');
}

function setupGoogleSignIn(clientId) {
  window.google.accounts.id.initialize({
    client_id: clientId,
    callback: handleGoogleAuthCallback,
    auto_select: false,
  });
  googleSignInReady = true;

  const modal = document.getElementById('auth-modal');
  if (modal && !modal.classList.contains('hidden')) {
    renderGoogleSignInButton(
      document.getElementById('tab-btn-login')?.classList.contains('active') ? 'login' : 'register'
    );
  }
}

function setGoogleSignInMessage(message) {
  ['google-signin-login', 'google-signin-register'].forEach(id => {
    const container = document.getElementById(id);
    if (!container) return;
    container.textContent = message;
    container.classList.add('google-signin-unavailable');
  });
}

function renderGoogleSignInButton(mode) {
  if (!googleSignInReady || !window.google?.accounts?.id) return;
  const container = document.getElementById(`google-signin-${mode}`);
  if (!container) return;

  container.replaceChildren();
  container.classList.remove('google-signin-unavailable');
  window.google.accounts.id.renderButton(container, {
    type: 'standard',
    theme: 'outline',
    size: 'large',
    text: mode === 'login' ? 'continue_with' : 'signup_with',
    shape: 'rectangular',
    width: Math.min(380, Math.max(220, Math.floor(container.getBoundingClientRect().width)))
  });
}

async function handleGoogleAuthCallback(response) {
  if (!response?.credential) {
    showAuthAlert('Google sign-in was cancelled.');
    return;
  }
  await processGoogleAuthPayload({ credential: response.credential });
}

async function processGoogleAuthPayload(googleData) {
  try {
    const result = await apiFetch('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify(googleData)
    });

    authToken = result.token;
    currentUser = result.user;
    persistAuthSession(authToken, currentUser);

    state = { ...defaultState(), ...(result.data || result.user?.data || {}) };

    saveState();
    closeModal('auth-modal');
    goToApp();
    showToast(`Welcome, ${escHtml(currentUser.name)}!`);
  } catch (err) {
    showAuthAlert(err.message || 'Google sign-in failed. Please try again.');
  }
}

// 4. Perfect Log Out
async function logout() {
  const confirmed = confirm('Are you sure you want to log out? Your tasks, goals, and study data are safely saved.');
  if (!confirmed) return;

  // Notify backend server of logout
  if (authToken) {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (e) {}
  }

  // Disable Google Auto-Select if GIS is loaded
  if (window.google?.accounts?.id?.disableAutoSelect) {
    try {
      window.google.accounts.id.disableAutoSelect();
    } catch (e) {}
  }

  // Clear active session
  clearTimeout(syncTimer);
  syncTimer = null;
  clearLocalSession();

  // Reset in-memory state cleanly
  state = defaultState();

  // Close any open modals
  document.querySelectorAll('.modal-overlay').forEach(el => el.classList.add('hidden'));

  // Switch display from App back to Splash Screen
  const appEl = document.getElementById('app');
  const splashEl = document.getElementById('splash-screen');
  if (appEl) appEl.classList.add('hidden');
  if (splashEl) splashEl.classList.remove('hidden');

  // Reset active page back to dashboard
  document.querySelectorAll('.nav-item').forEach(el => {
    el.classList.toggle('active', el.dataset.page === 'dashboard');
  });

  history.replaceState({ studyflow: true, page: 'landing' }, '', '#/landing');
  updateSplashNav();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  showToast('You have been logged out safely.');
}

// ============================
// NAVIGATION & SCREENS
// ============================
function goToProfile() {
  if (!currentUser || !state.profile) {
    openAuthModal('register');
    return;
  }
  document.getElementById('splash-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  navigate('profile');
  fillProfileForm();
}

function goToApp(options = {}) {
  document.getElementById('splash-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  const targetPage = options.page || 'dashboard';
  navigate(targetPage, options);
  updateSidebarProfile();
  refreshDashboard();
  updateSplashNav();
}

function navigate(page, options = {}) {
  // If attempting to access an app page while logged out, show auth modal
  if ((!currentUser || !state.profile) && page !== 'landing') {
    openAuthModal('login');
    return;
  }

  const target = document.getElementById('page-' + page);
  if (!target) return;

  const historyMode = options.historyMode || 'push';
  const targetHash = '#/' + page;

  if (historyMode === 'push') {
    if (window.location.hash !== targetHash) {
      history.pushState({ studyflow: true, page }, '', targetHash);
    }
  } else if (historyMode === 'replace') {
    history.replaceState({ studyflow: true, page }, '', targetHash);
  }

  // Update nav item active states
  document.querySelectorAll('.nav-item').forEach(el => {
    el.classList.toggle('active', el.dataset.page === page);
  });

  // Switch visible page view
  document.querySelectorAll('.page').forEach(el => el.classList.remove('active'));
  target.classList.add('active');
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // Update Previous / Back button visibility
  updateBackButtons(page);

  // Refresh page data
  if (page === 'dashboard') refreshDashboard();
  if (page === 'goals') renderGoals();
  if (page === 'tasks') renderTasks();
  if (page === 'reminders') renderReminders();
  if (page === 'planner') renderPlanner();
  if (page === 'profile') fillProfileForm();

  // Close mobile sidebar if open
  closeSidebar();
}

function updateBackButtons(page) {
  const mobileBackBtn = document.getElementById('mobile-back-btn');
  if (mobileBackBtn) {
    if (page === 'dashboard' || page === 'landing') {
      mobileBackBtn.classList.add('hidden');
    } else {
      mobileBackBtn.classList.remove('hidden');
    }
  }
}

function goBack() {
  // 1. If any modal is open, close modal
  const openModal = document.querySelector('.modal-overlay:not(.hidden)');
  if (openModal) {
    openModal.classList.add('hidden');
    return;
  }

  // 2. If mobile sidebar is open, close sidebar
  const sidebar = document.getElementById('sidebar');
  if (sidebar && sidebar.classList.contains('open')) {
    closeSidebar();
    return;
  }

  // 3. Navigate back in history if possible
  const currentHash = window.location.hash.replace(/^#\/?/, '').trim();
  if (currentHash && currentHash !== 'dashboard' && currentHash !== 'landing') {
    window.history.back();
  } else {
    // If already at dashboard or root, ensure on dashboard
    navigate('dashboard');
  }
}

// Global handler for browser Back/Forward buttons and hash navigation
function handleRouteTransition(event) {
  let targetPage = '';

  // 1. First check event state
  if (event && event.state && event.state.page) {
    targetPage = event.state.page;
  }

  // 2. Check window.location.hash if state is missing
  if (!targetPage) {
    const hash = window.location.hash.replace(/^#\/?/, '').trim();
    if (hash) {
      targetPage = hash;
    } else {
      targetPage = (currentUser && state.profile) ? 'dashboard' : 'landing';
    }
  }

  // 3. If target is landing or user is logged out
  if (targetPage === 'landing' || !currentUser || !state.profile) {
    document.getElementById('app')?.classList.add('hidden');
    document.getElementById('splash-screen')?.classList.remove('hidden');
    document.querySelectorAll('.modal-overlay').forEach(el => el.classList.add('hidden'));
    updateSplashNav();
    return;
  }

  // 4. Otherwise display app and navigate to page
  document.getElementById('splash-screen')?.classList.add('hidden');
  document.getElementById('app')?.classList.remove('hidden');
  navigate(targetPage, { historyMode: 'none' });
}

window.addEventListener('popstate', handleRouteTransition);
window.addEventListener('hashchange', handleRouteTransition);

// Keyboard support for Previous Page ("previous key": Backspace or Alt+Left)
window.addEventListener('keydown', (e) => {
  const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
  const isInput = activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select' || (document.activeElement && document.activeElement.isContentEditable);

  // Escape key closes modals
  if (e.key === 'Escape') {
    const openModal = document.querySelector('.modal-overlay:not(.hidden)');
    if (openModal) {
      openModal.classList.add('hidden');
      return;
    }
  }

  // Backspace key as previous page when not typing in form inputs
  if (e.key === 'Backspace' && !isInput) {
    e.preventDefault();
    goBack();
    return;
  }

  // Alt + LeftArrow (Standard browser previous page shortcut)
  if (e.altKey && e.key === 'ArrowLeft') {
    e.preventDefault();
    goBack();
    return;
  }
});

// ============================
// SIDEBAR (MOBILE DRAWER)
// ============================
function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  sidebar.classList.toggle('open');

  let overlay = document.getElementById('sidebar-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'sidebar-overlay';
    overlay.id = 'sidebar-overlay';
    overlay.onclick = closeSidebar;
    document.body.appendChild(overlay);
  }
  overlay.classList.toggle('visible', sidebar.classList.contains('open'));
}

function closeSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (sidebar) sidebar.classList.remove('open');
  const overlay = document.getElementById('sidebar-overlay');
  if (overlay) overlay.classList.remove('visible');
}

// ============================
// PROFILE & STUDENT DETAILS
// ============================
function toggleEducationFields() {
  const type = document.getElementById('p-type').value;
  const classField = document.getElementById('f-class');
  const semField = document.getElementById('f-semester');
  if (classField) classField.classList.toggle('hidden', type !== 'school');
  if (semField) semField.classList.toggle('hidden', type !== 'college');
}

function updateAvatarPreview() {
  const nameInput = document.getElementById('p-name');
  const name = nameInput ? nameInput.value.trim() : '';
  const initials = getInitials(name);
  
  const bigAvatar = document.getElementById('profile-avatar-big');
  const nameDisplay = document.getElementById('avatar-name-display');
  const subDisplay = document.getElementById('avatar-sub-display');

  if (bigAvatar) bigAvatar.textContent = initials || '?';
  if (nameDisplay) nameDisplay.textContent = name || 'Student Name';
  if (subDisplay) {
    const inst = document.getElementById('p-institution')?.value.trim();
    subDisplay.textContent = inst || 'StudyFlow Student';
  }
}

function saveProfile() {
  const name = document.getElementById('p-name').value.trim();
  const type = document.getElementById('p-type').value;

  if (!name) {
    showToast('⚠️ Please enter your full name.');
    document.getElementById('p-name').focus();
    return;
  }
  if (!type) {
    showToast('⚠️ Please choose your institution type.');
    document.getElementById('p-type').focus();
    return;
  }

  state.profile = {
    ...(state.profile || {}),
    name,
    type,
    email: (currentUser && currentUser.email) || (state.profile && state.profile.email) || '',
    picture: (state.profile && state.profile.picture) || (currentUser && currentUser.picture) || '',
    institution: document.getElementById('p-institution').value.trim(),
    class: document.getElementById('p-class').value,
    semester: document.getElementById('p-semester').value,
    dept: document.getElementById('p-dept').value.trim(),
    goalText: document.getElementById('p-goal-text').value.trim(),
    dailyHours: parseFloat(document.getElementById('p-hours').value) || 5,
  };

  saveState();
  updateSidebarProfile();
  showToast('Profile saved successfully!');
  setTimeout(() => navigate('dashboard'), 600);
}

function fillProfileForm() {
  const p = state.profile;
  if (!p) return;
  
  if (document.getElementById('p-name')) document.getElementById('p-name').value = p.name || '';
  if (document.getElementById('p-type')) document.getElementById('p-type').value = p.type || '';
  toggleEducationFields();
  if (document.getElementById('p-institution')) document.getElementById('p-institution').value = p.institution || '';
  if (document.getElementById('p-class')) document.getElementById('p-class').value = p.class || '';
  if (document.getElementById('p-semester')) document.getElementById('p-semester').value = p.semester || '';
  if (document.getElementById('p-dept')) document.getElementById('p-dept').value = p.dept || '';
  if (document.getElementById('p-goal-text')) document.getElementById('p-goal-text').value = p.goalText || '';
  if (document.getElementById('p-hours')) document.getElementById('p-hours').value = p.dailyHours || 5;
  updateAvatarPreview();
}

function updateSidebarProfile() {
  const p = state.profile;
  if (!p) return;
  const initials = getInitials(p.name);
  
  const sideAvatar = document.getElementById('sidebar-avatar');
  const mobAvatar = document.getElementById('mobile-avatar');
  const sideName = document.getElementById('sidebar-name');
  const sideClass = document.getElementById('sidebar-class');

  if (sideAvatar) sideAvatar.textContent = initials;
  if (mobAvatar) mobAvatar.textContent = initials;
  if (sideName) sideName.textContent = p.name;

  let sub = '';
  if (p.type === 'school' && p.class) sub = p.class;
  else if (p.type === 'college' && p.semester) sub = p.semester;
  if (p.dept) sub += (sub ? ' · ' : '') + p.dept;
  
  if (sideClass) sideClass.textContent = sub || (p.institution || 'StudyFlow Student');
}

function getInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ============================
// DASHBOARD
// ============================
function refreshDashboard() {
  setGreeting();
  setTodayDate();
  updateStatCards();
  renderWeeklyChart();
  renderDashTasks();
  renderDashGoals();
}

function setGreeting() {
  const hour = new Date().getHours();
  const firstName = state.profile?.name?.split(' ')[0] || 'Student';
  let emoji = '☀️';
  let time = 'Morning';

  if (hour >= 12 && hour < 17) {
    time = 'Afternoon';
    emoji = '🌤️';
  } else if (hour >= 17 && hour < 21) {
    time = 'Evening';
    emoji = '🌆';
  } else if (hour >= 21 || hour < 5) {
    time = 'Night';
    emoji = '🌙';
  }

  const el = document.getElementById('greeting');
  if (el) el.textContent = `Good ${time}, ${firstName}! ${emoji}`;
}

function setTodayDate() {
  const el = document.getElementById('today-date');
  if (!el) return;
  const now = new Date();
  const dateFormatted = now.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  el.innerHTML = `<i class="fa fa-calendar-day"></i> <span>${dateFormatted}</span>`;
}

function updateStatCards() {
  const today = todayStr();
  const todayTasks = state.tasks.filter(t => t.date === today);
  const doneTasks = todayTasks.filter(t => t.done);
  
  const studyHours = state.sessions
    .filter(s => s.date === today)
    .reduce((sum, s) => sum + calcDuration(s.start, s.end), 0);

  const activeGoalsCount = state.goals.filter(g => (g.progress || 0) < 100).length;

  const statGoalsEl = document.getElementById('stat-goals');
  const statTasksEl = document.getElementById('stat-tasks');
  const statDoneEl = document.getElementById('stat-done');
  const statHoursEl = document.getElementById('stat-hours');

  if (statGoalsEl) statGoalsEl.textContent = activeGoalsCount;
  if (statTasksEl) statTasksEl.textContent = todayTasks.length;
  if (statDoneEl) statDoneEl.textContent = doneTasks.length;
  if (statHoursEl) statHoursEl.textContent = studyHours.toFixed(1) + 'h';
}

/* Weekly Study Overview Visual Chart */
function renderWeeklyChart() {
  const container = document.getElementById('weekly-chart-bars');
  if (!container) return;

  const daysShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = new Date();
  const currentDayIndex = today.getDay();
  const startOfWeek = new Date(today);
  startOfWeek.setDate(today.getDate() - currentDayIndex);

  const targetHours = state.profile?.dailyHours || 5;

  // Compute daily hours for the 7 days of this week
  const weekData = daysShort.map((dayName, idx) => {
    const d = new Date(startOfWeek);
    d.setDate(startOfWeek.getDate() + idx);
    const dateStr = localDateStr(d);
    const sessions = state.sessions.filter(s => s.date === dateStr);
    const hours = sessions.reduce((sum, s) => sum + calcDuration(s.start, s.end), 0);
    const isToday = dateStr === todayStr();
    return {
      dayName,
      dateNum: d.getDate(),
      dateStr,
      hours,
      isToday
    };
  });

  const maxVal = Math.max(targetHours, ...weekData.map(d => d.hours), 4);

  container.innerHTML = weekData.map(item => {
    const heightPercent = Math.min(100, Math.max(6, Math.round((item.hours / maxVal) * 100)));
    const reachedTarget = item.hours >= targetHours && item.hours > 0;
    
    return `
      <div class="weekly-bar-col ${item.isToday ? 'today' : ''}">
        <div class="bar-val">${item.hours > 0 ? item.hours.toFixed(1) + 'h' : '0h'}</div>
        <div class="bar-track" title="${item.dayName}: ${item.hours.toFixed(1)} hours logged">
          <div class="bar-fill ${reachedTarget ? 'highlight' : ''}" style="height: ${heightPercent}%;"></div>
        </div>
        <div class="bar-label">${item.dayName}</div>
      </div>
    `;
  }).join('');
}

function renderDashTasks() {
  const container = document.getElementById('dash-tasks-list');
  if (!container) return;
  const today = todayStr();
  const items = state.tasks.filter(t => t.date === today).slice(0, 5);

  if (!items.length) {
    container.innerHTML = `
      <div class="empty-state-small">
        No tasks scheduled for today. <a onclick="openModal('task-modal')">Add a task →</a>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map(t => `
    <div class="task-item ${t.done ? 'done' : ''}" style="padding:0.75rem 1rem;">
      <div class="task-check ${t.done ? 'checked' : ''}" onclick="toggleTask('${t.id}')">
        ${t.done ? '<i class="fa fa-check"></i>' : ''}
      </div>
      <div class="task-info">
        <div class="task-name" style="font-size:0.92rem;">${escHtml(t.name)}</div>
        <div class="task-meta" style="font-size:0.76rem;">
          ${t.subject ? `<span class="task-badge-subject">${escHtml(t.subject)}</span>` : ''}
          ${t.time ? `<span>⏱ ${t.time} min</span>` : ''}
        </div>
      </div>
      <div class="p-dot p-${t.priority}" title="${t.priority} priority"></div>
    </div>
  `).join('');
}

function renderDashGoals() {
  const container = document.getElementById('dash-goals-list');
  if (!container) return;
  const items = state.goals.slice(0, 4);

  if (!items.length) {
    container.innerHTML = `
      <div class="empty-state-small">
        No goals set yet. <a onclick="openModal('goal-modal')">Create your first goal →</a>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map(g => {
    const progress = Math.min(100, Math.max(0, g.progress || 0));
    return `
      <div style="background:var(--surface-alt); border:1px solid var(--border-light); border-radius:var(--radius-sm); padding:0.85rem 1rem;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
          <div style="font-size:0.92rem; font-weight:700; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
            ${escHtml(g.title)}
          </div>
          <span class="priority-badge badge-${g.priority}">${g.priority}</span>
        </div>
        ${g.subject ? `<div style="font-size:0.78rem; font-weight:700; color:var(--royal-blue); margin-bottom:0.45rem;">${escHtml(g.subject)}</div>` : ''}
        <div class="progress-bar" style="height:6px;">
          <div class="progress-fill ${progress >= 80 ? 'high-prog' : 'med-prog'}" style="width:${progress}%;"></div>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:0.74rem; color:var(--text-muted); margin-top:0.35rem;">
          <span>${g.date ? 'Target: ' + formatDate(g.date) : 'Ongoing'}</span>
          <span style="font-weight:700; color:var(--text);">${progress}%</span>
        </div>
      </div>
    `;
  }).join('');
}

// Daily Quotes
const quotes = [
  { text: "Success is the sum of small efforts repeated day in and day out.", author: "Robert Collier" },
  { text: "The secret of getting ahead is getting started.", author: "Mark Twain" },
  { text: "Education is the most powerful weapon which you can use to change the world.", author: "Nelson Mandela" },
  { text: "Study hard, for the well is deep and our brains are shallow.", author: "Richard Baxter" },
  { text: "You don't have to be great to start, but you have to start to be great.", author: "Zig Ziglar" },
  { text: "The beautiful thing about learning is that no one can take it away from you.", author: "B.B. King" },
  { text: "An investment in knowledge pays the best interest.", author: "Benjamin Franklin" },
  { text: "Today a reader, tomorrow a leader.", author: "Margaret Fuller" },
  { text: "Genius is 1% inspiration and 99% perspiration.", author: "Thomas Edison" },
  { text: "Push yourself, because no one else is going to do it for you.", author: "Eleanor Roosevelt" },
];

function setDailyQuote() {
  const day = new Date().getDate();
  const q = quotes[day % quotes.length];
  const qEl = document.getElementById('daily-quote');
  const aEl = document.getElementById('quote-author');
  if (qEl) qEl.textContent = q.text;
  if (aEl) aEl.textContent = '— ' + q.author;
}

// ============================
// GOALS
// ============================
function addGoal() {
  const title = document.getElementById('g-title').value.trim();
  if (!title) {
    showToast('⚠️ Goal title is required.');
    document.getElementById('g-title').focus();
    return;
  }

  const goal = {
    id: uid(),
    title,
    subject: document.getElementById('g-subject').value.trim(),
    date: document.getElementById('g-date').value,
    hours: parseFloat(document.getElementById('g-hours').value) || 0,
    priority: document.getElementById('g-priority').value,
    notes: document.getElementById('g-notes').value.trim(),
    progress: 0,
    createdAt: Date.now(),
  };

  state.goals.push(goal);
  saveState();
  closeModal('goal-modal');
  clearForm(['g-title', 'g-subject', 'g-date', 'g-hours', 'g-notes']);
  renderGoals();
  refreshDashboard();
  showToast('🎯 Goal created successfully!');
}

function renderGoals() {
  const container = document.getElementById('goals-list');
  if (!container) return;

  if (!state.goals.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🎯</div>
        <h4>No study goals set yet</h4>
        <p>Break your coursework into realistic, trackable milestones with deadlines.</p>
        <button class="btn-primary" style="margin-top:1.25rem;" onclick="openModal('goal-modal')">
          <i class="fa fa-plus"></i> Set First Goal
        </button>
      </div>
    `;
    return;
  }

  container.innerHTML = state.goals.map(g => {
    const daysLeft = g.date ? Math.ceil((new Date(g.date) - new Date()) / 86400000) : null;
    const progress = Math.min(100, Math.max(0, g.progress || 0));
    
    let daysBadge = '';
    if (daysLeft !== null) {
      if (daysLeft > 0) daysBadge = `<span><i class="fa fa-hourglass-half"></i> ${daysLeft} days remaining</span>`;
      else if (daysLeft === 0) daysBadge = `<span style="color:var(--coral); font-weight:700;"><i class="fa fa-triangle-exclamation"></i> Due today!</span>`;
      else daysBadge = `<span style="color:var(--coral);"><i class="fa fa-circle-exclamation"></i> Overdue</span>`;
    }

    return `
      <div class="goal-card ${g.priority}">
        <div class="goal-card-top">
          <div class="goal-card-title">${escHtml(g.title)}</div>
          <span class="priority-badge badge-${g.priority}">${g.priority}</span>
        </div>

        ${g.subject ? `<div class="goal-card-subject"><i class="fa fa-book-bookmark"></i> ${escHtml(g.subject)}</div>` : ''}

        <div class="goal-card-meta">
          ${g.date ? `<span><i class="fa fa-calendar-day"></i> Target: ${formatDate(g.date)}</span>` : ''}
          ${daysBadge}
          ${g.hours ? `<span><i class="fa fa-clock"></i> ${g.hours}h/day</span>` : ''}
        </div>

        ${g.notes ? `<div class="goal-notes">${escHtml(g.notes)}</div>` : ''}

        <div class="goal-progress">
          <div class="progress-header">
            <span>Completion Status</span>
            <span>${progress}%</span>
          </div>
          <div class="progress-bar">
            <div class="progress-fill ${progress >= 80 ? 'high-prog' : 'med-prog'}" style="width:${progress}%;"></div>
          </div>
        </div>

        <div class="goal-actions">
          <button class="btn-update-prog" onclick="updateGoalProgress('${g.id}')">
            <i class="fa fa-sliders"></i> Update Progress
          </button>
          <button class="icon-btn delete" onclick="deleteGoal('${g.id}')" title="Delete Goal">
            <i class="fa fa-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function updateGoalProgress(id) {
  const goal = state.goals.find(g => g.id === id);
  if (!goal) return;
  const val = prompt(`Update progress for "${goal.title}" (0 - 100%):`, goal.progress || 0);
  if (val === null) return;
  const num = Math.min(100, Math.max(0, parseInt(val, 10) || 0));
  goal.progress = num;
  saveState();
  renderGoals();
  refreshDashboard();
  showToast(`📊 Goal progress updated to ${num}%`);
}

function deleteGoal(id) {
  if (!confirm('Are you sure you want to delete this study goal?')) return;
  state.goals = state.goals.filter(g => g.id !== id);
  saveState();
  renderGoals();
  refreshDashboard();
  showToast('🗑️ Goal removed.');
}

// ============================
// TASKS
// ============================
function addTask() {
  const name = document.getElementById('t-name').value.trim();
  if (!name) {
    showToast('⚠️ Task description is required.');
    document.getElementById('t-name').focus();
    return;
  }

  const hasReminder = document.getElementById('t-reminder-toggle').checked;
  const task = {
    id: uid(),
    name,
    subject: document.getElementById('t-subject').value.trim(),
    date: document.getElementById('t-date').value || todayStr(),
    priority: document.getElementById('t-priority').value,
    time: parseInt(document.getElementById('t-time').value, 10) || 0,
    notes: document.getElementById('t-notes').value.trim(),
    done: false,
    reminderTime: hasReminder ? document.getElementById('t-reminder-time').value : null,
    createdAt: Date.now(),
  };

  state.tasks.push(task);

  // Auto-schedule reminder if enabled
  if (task.reminderTime) {
    state.reminders.push({
      id: uid(),
      title: '📌 ' + task.name,
      date: task.date,
      time: task.reminderTime,
      repeat: 'none',
      note: task.subject || '',
      fired: false,
      createdAt: Date.now(),
    });
  }

  saveState();
  closeModal('task-modal');
  clearForm(['t-name', 't-subject', 't-date', 't-time', 't-notes', 't-reminder-time']);
  document.getElementById('t-reminder-toggle').checked = false;
  document.getElementById('t-reminder-time-field').classList.add('hidden');
  renderTasks();
  refreshDashboard();
  showToast('✅ Task added to your schedule!');
}

function toggleTaskReminder() {
  const checked = document.getElementById('t-reminder-toggle').checked;
  document.getElementById('t-reminder-time-field').classList.toggle('hidden', !checked);
}

function toggleTask(id) {
  const task = state.tasks.find(t => t.id === id);
  if (!task) return;
  task.done = !task.done;
  saveState();
  renderTasks();
  renderDashTasks();
  updateStatCards();
  if (task.done) {
    showToast('🎉 Task completed! Great job.');
  }
}

function deleteTask(id) {
  state.tasks = state.tasks.filter(t => t.id !== id);
  saveState();
  renderTasks();
  refreshDashboard();
  showToast('🗑️ Task removed.');
}

function filterTasks(filter, btn) {
  state.currentFilter = filter;
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderTasks();
}

function renderTasks() {
  const container = document.getElementById('tasks-list');
  if (!container) return;

  let items = [...state.tasks].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const pd = { high: 0, medium: 1, low: 2 };
    return pd[a.priority] - pd[b.priority];
  });

  const f = state.currentFilter;
  if (f === 'pending') items = items.filter(t => !t.done);
  else if (f === 'done') items = items.filter(t => t.done);
  else if (f === 'high') items = items.filter(t => t.priority === 'high');
  else if (f === 'medium') items = items.filter(t => t.priority === 'medium');
  else if (f === 'low') items = items.filter(t => t.priority === 'low');

  if (!items.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">✅</div>
        <h4>No tasks in this view</h4>
        <p>You have no tasks matching this filter. Switch filters or add a new task.</p>
        <button class="btn-primary" style="margin-top:1.25rem;" onclick="openModal('task-modal')">
          <i class="fa fa-plus"></i> Add New Task
        </button>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map(t => `
    <div class="task-item ${t.done ? 'done' : ''}">
      <div class="task-check ${t.done ? 'checked' : ''}" onclick="toggleTask('${t.id}')">
        ${t.done ? '<i class="fa fa-check"></i>' : ''}
      </div>
      <div class="task-info">
        <div class="task-name">${escHtml(t.name)}</div>
        <div class="task-meta">
          ${t.subject ? `<span class="task-badge-subject"><i class="fa fa-book-bookmark"></i> ${escHtml(t.subject)}</span>` : ''}
          ${t.date ? `<span><i class="fa fa-calendar-day"></i> ${formatDate(t.date)}</span>` : ''}
          ${t.time ? `<span class="task-badge-time"><i class="fa fa-clock"></i> ${t.time} min</span>` : ''}
          ${t.reminderTime ? `<span style="color:var(--yellow-dark); font-weight:700;"><i class="fa fa-bell"></i> ${t.reminderTime}</span>` : ''}
        </div>
        ${t.notes ? `<div style="font-size:0.8rem; color:var(--text-secondary); margin-top:0.35rem; line-height:1.35;">${escHtml(t.notes)}</div>` : ''}
      </div>
      <div class="task-right">
        <div class="p-dot p-${t.priority}" title="${t.priority} priority"></div>
        <button class="icon-btn delete" onclick="deleteTask('${t.id}')" title="Delete Task">
          <i class="fa fa-trash"></i>
        </button>
      </div>
    </div>
  `).join('');
}

// ============================
// STUDY PLANNER (Day, Week, Month)
// ============================
function addSession() {
  const title = document.getElementById('s-title').value.trim();
  if (!title) {
    showToast('⚠️ Session title is required.');
    document.getElementById('s-title').focus();
    return;
  }

  const session = {
    id: uid(),
    title,
    subject: document.getElementById('s-subject').value.trim(),
    date: document.getElementById('s-date').value || todayStr(),
    start: document.getElementById('s-start').value,
    end: document.getElementById('s-end').value,
    type: document.getElementById('s-type').value,
    notes: document.getElementById('s-notes').value.trim(),
    createdAt: Date.now(),
  };

  state.sessions.push(session);
  saveState();
  closeModal('session-modal');
  clearForm(['s-title', 's-subject', 's-date', 's-start', 's-end', 's-notes']);
  renderPlanner();
  refreshDashboard();
  showToast('📅 Study session scheduled!');
}

function deleteSession(id) {
  state.sessions = state.sessions.filter(s => s.id !== id);
  saveState();
  renderPlanner();
  refreshDashboard();
  showToast('🗑️ Session removed.');
}

function switchPlannerTab(tab, btn) {
  state.currentPlannerTab = tab;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.querySelectorAll('.planner-view').forEach(v => v.classList.remove('active-view'));
  
  const targetView = document.getElementById('planner-' + tab);
  if (targetView) targetView.classList.add('active-view');
  renderPlanner();
}

function renderPlanner() {
  renderDayView();
  renderWeekView();
  renderMonthView();
}

function renderDayView() {
  const container = document.getElementById('day-schedule');
  if (!container) return;
  const today = todayStr();
  const items = state.sessions
    .filter(s => s.date === today)
    .sort((a, b) => (a.start || '').localeCompare(b.start || ''));

  if (!items.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📅</div>
        <h4>No sessions scheduled for today</h4>
        <p>Plan your daily lectures, revision sprints, practice problems or rest breaks.</p>
        <button class="btn-primary" style="margin-top:1.25rem;" onclick="openModal('session-modal')">
          <i class="fa fa-plus"></i> Schedule Today's Study
        </button>
      </div>
    `;
    return;
  }

  const icons = {
    study: '📖',
    revision: '🔁',
    practice: '✏️',
    exam: '📝',
    break: '☕'
  };

  container.innerHTML = items.map(s => `
    <div class="session-card">
      <div class="session-time-badge">
        <i class="fa fa-clock"></i> ${s.start || '--:--'} – ${s.end || '--:--'}
      </div>
      <div class="session-type-icon">${icons[s.type] || '📖'}</div>
      <div class="session-info">
        <div class="session-title">${escHtml(s.title)}</div>
        <div class="session-subject">
          ${s.subject ? `<strong>${escHtml(s.subject)}</strong>` : ''}
          ${s.notes ? ` · <span>${escHtml(s.notes)}</span>` : ''}
        </div>
      </div>
      <button class="session-delete" onclick="deleteSession('${s.id}')" title="Delete Session">
        <i class="fa fa-trash"></i>
      </button>
    </div>
  `).join('');
}

function renderWeekView() {
  const grid = document.getElementById('week-grid');
  if (!grid) return;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = new Date();
  const startOfWeek = new Date(today);
  startOfWeek.setDate(today.getDate() - today.getDay());

  grid.innerHTML = days.map((day, i) => {
    const d = new Date(startOfWeek);
    d.setDate(startOfWeek.getDate() + i);
    const ds = localDateStr(d);
    const sessions = state.sessions.filter(s => s.date === ds);
    const isToday = ds === todayStr();

    return `
      <div class="week-day ${isToday ? 'today' : ''}">
        <div class="week-day-header">
          <span>${day}</span>
          <span class="week-day-num">${d.getDate()}</span>
        </div>
        <div style="flex:1; display:flex; flex-direction:column;">
          ${sessions.map(s => `
            <div class="week-session-mini" title="${escHtml(s.title)} (${s.start || ''})">
              ${s.start ? `<span>${s.start}</span> ` : ''}${escHtml(s.title)}
            </div>
          `).join('')}
          ${!sessions.length ? '<div style="font-size:0.75rem; color:var(--text-muted); padding:0.5rem 0;">No sessions</div>' : ''}
        </div>
      </div>
    `;
  }).join('');
}

function buildWeekGrid() {
  renderWeekView();
}

function renderMonthView() {
  const cal = document.getElementById('month-calendar');
  if (!cal) return;
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  let html = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    .map(d => `<div style="text-align:center; font-size:0.75rem; font-weight:800; color:var(--text-muted); text-transform:uppercase; padding:0.4rem 0;">${d}</div>`)
    .join('');

  // Leading empty cells
  for (let i = 0; i < firstDay; i++) {
    html += `<div class="month-cell" style="opacity:0.25;"></div>`;
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const ds = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const sessions = state.sessions.filter(s => s.date === ds);
    const isToday = ds === todayStr();

    html += `
      <div class="month-cell ${isToday ? 'today' : ''}">
        <div class="month-cell-day">${day}</div>
        <div class="month-dots-container">
          ${sessions.map(s => `<span class="month-session-dot" title="${escHtml(s.title)}"></span>`).join('')}
        </div>
      </div>
    `;
  }

  cal.innerHTML = html;
}

function buildMonthCalendar() {
  renderMonthView();
}

// ============================
// REMINDERS
// ============================
function addReminder() {
  const title = document.getElementById('r-title').value.trim();
  const time = document.getElementById('r-time').value;

  if (!title) {
    showToast('⚠️ Reminder title is required.');
    document.getElementById('r-title').focus();
    return;
  }
  if (!time) {
    showToast('⚠️ Please choose a reminder time.');
    document.getElementById('r-time').focus();
    return;
  }

  const reminder = {
    id: uid(),
    title,
    date: document.getElementById('r-date').value || todayStr(),
    time,
    repeat: document.getElementById('r-repeat').value,
    note: document.getElementById('r-note').value.trim(),
    fired: false,
    createdAt: Date.now(),
  };

  state.reminders.push(reminder);
  saveState();
  closeModal('reminder-modal');
  clearForm(['r-title', 'r-date', 'r-time', 'r-note']);
  renderReminders();
  showToast('🔔 Reminder created successfully!');
}

function deleteReminder(id) {
  state.reminders = state.reminders.filter(r => r.id !== id);
  saveState();
  renderReminders();
  showToast('🗑️ Reminder deleted.');
}

function renderReminders() {
  const container = document.getElementById('reminders-list');
  if (!container) return;

  const sorted = [...state.reminders].sort((a, b) => (a.time || '').localeCompare(b.time || ''));

  if (!sorted.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🔔</div>
        <h4>No reminders scheduled</h4>
        <p>Set timed reminders for assignments, mock tests, and daily study blocks.</p>
        <button class="btn-primary" style="margin-top:1.25rem;" onclick="openModal('reminder-modal')">
          <i class="fa fa-plus"></i> Set First Reminder
        </button>
      </div>
    `;
    return;
  }

  const repeatLabels = {
    none: 'One-time',
    daily: 'Daily',
    weekly: 'Weekly',
    weekdays: 'Weekdays'
  };

  container.innerHTML = sorted.map(r => `
    <div class="reminder-item">
      <div class="reminder-icon-box">
        <i class="fa fa-bell"></i>
      </div>
      <div class="reminder-info">
        <div class="reminder-title">${escHtml(r.title)}</div>
        <div class="reminder-meta">
          <span class="reminder-time-tag"><i class="fa fa-clock"></i> ${r.time}</span>
          ${r.date ? `<span><i class="fa fa-calendar-day"></i> ${formatDate(r.date)}</span>` : ''}
          <span class="reminder-repeat-tag">${repeatLabels[r.repeat] || 'One-time'}</span>
          ${r.note ? `<span>· ${escHtml(r.note)}</span>` : ''}
        </div>
      </div>
      <button class="reminder-delete" onclick="deleteReminder('${r.id}')" title="Delete Reminder">
        <i class="fa fa-trash"></i>
      </button>
    </div>
  `).join('');
}

function checkReminders() {
  const now = new Date();
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const today = todayStr();
  const dayOfWeek = now.getDay(); // 0=Sun, 6=Sat

  state.reminders.forEach(r => {
    if (r.fired && r.repeat === 'none') return;
    if (r.time !== currentTime) return;

    let shouldFire = false;
    if (r.repeat === 'none' && r.date === today && !r.fired) shouldFire = true;
    else if (r.repeat === 'daily') shouldFire = true;
    else if (r.repeat === 'weekly' && r.date) {
      const rDay = new Date(`${r.date}T00:00:00`).getDay();
      if (dayOfWeek === rDay) shouldFire = true;
    } else if (r.repeat === 'weekdays' && dayOfWeek >= 1 && dayOfWeek <= 5) {
      shouldFire = true;
    }

    if (shouldFire) {
      r.fired = true;
      saveState();
      fireNotification(r.title, r.note || 'Time to focus on your studies!');
      showToast(`🔔 Reminder: ${escHtml(r.title)}`);
    }
  });
}

function fireNotification(title, body) {
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification('StudyFlow: ' + title, { body });
  }
}

// ============================
// STREAK TRACKING
// ============================
function updateStreak() {
  const today = todayStr();
  if (state.lastActiveDate !== today) {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yStr = localDateStr(yesterday);

    if (state.lastActiveDate === yStr) {
      state.streak = (state.streak || 0) + 1;
    } else if (!state.lastActiveDate) {
      state.streak = 1;
    } else {
      state.streak = 1;
    }
    state.lastActiveDate = today;
    saveState();
  }

  const el = document.getElementById('streak-num');
  if (el) el.textContent = state.streak || 1;
}

// ============================
// MODALS
// ============================
function openModal(id) {
  const modal = document.getElementById(id);
  if (modal) {
    modal.classList.remove('hidden');
    // Pre-fill today's date in date inputs if empty
    const dateInput = modal.querySelector('input[type="date"]');
    if (dateInput && !dateInput.value) {
      dateInput.value = todayStr();
    }
  }
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.classList.add('hidden');
}

function closeModalOutside(e, id) {
  if (e.target.id === id) closeModal(id);
}

// Escape key listener for closing open modals
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
  }
});

// ============================
// UTILITIES
// ============================
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function todayStr() {
  return localDateStr();
}

function formatDate(str) {
  if (!str) return '';
  const parts = str.split('-');
  if (parts.length !== 3) return str;
  const [y, m, d] = parts;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${parseInt(d, 10)} ${months[parseInt(m, 10) - 1]} ${y}`;
}

function calcDuration(start, end) {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  return Math.max(0, ((eh * 60 + em) - (sh * 60 + sm)) / 60);
}

function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clearForm(ids) {
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
}

let toastTimer;
function showToast(msg) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.innerHTML = msg;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 3200);
}
