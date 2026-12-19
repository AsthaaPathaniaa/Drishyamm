import { create } from 'zustand';
import { authService } from '../services/auth';
import { shinobiService } from '../services/shinobi';
import { connectSocket, disconnectSocket } from '../services/socket';
import { queryClient } from '../lib/queryClient';
import { useNotificationStore } from './notificationStore';
import { useInvestigationStore } from './investigationStore';
import { clearKeptSearch } from '@/modules/person-tracking/kept-search';
import { forgetPersonPhotos } from '@/modules/face/person-photo-cache';

// Everything one account fetched or collected in this tab. Cleared at logout
// and again at login, so the next account never sees the last one's cameras,
// sites or alerts (the cache keys aren't per user).
function clearUserData() {
  try { queryClient.cancelQueries(); queryClient.clear(); } catch { /* ignore */ }
  try { useNotificationStore.getState().clear?.(); } catch { /* ignore */ }
  try { useInvestigationStore.getState().clear?.(); } catch { /* ignore */ }
  // Track a person keeps the operator's subject photo and their findings in
  // this tab's sessionStorage so the search survives navigation. Signing out
  // does not touch sessionStorage on its own, so without this the next person
  // to sign in at the same machine opens that page on the last operator's
  // investigation — their face, their stays, their cameras.
  try { clearKeptSearch(); } catch { /* ignore */ }
  // Known people keeps each person's enrolled photograph in this tab's memory
  // so a search or a tab switch does not re-download faces already on screen.
  // Those are photographs of identified people: the next operator to sign in
  // at the same machine must not be handed the last organisation's faces.
  try { forgetPersonPhotos(); } catch { /* ignore */ }
}

export const useAuthStore = create((set) => ({
  user: authService.getCurrentUser(),
  token: authService.getToken(),
  isAuthenticated: authService.isAuthenticated(),

  login: async (email, password) => {
    const data = await authService.login(email, password);
    clearUserData();
    set({
      user: data.user,
      token: data.token,
      isAuthenticated: true,
    });
    // Open the socket immediately so AI events / live overlays start flowing
    connectSocket();
    return data;
  },

  logout: async () => {
    await authService.logout();
    shinobiService.clearCache();
    disconnectSocket();
    clearUserData();
    set({ user: null, token: null, isAuthenticated: false });
  },

  register: async (userData) => {
    const data = await authService.register(userData);
    clearUserData();
    // Auto-login: persist tokens exactly like login does
    if (data.token) {
      localStorage.setItem('auth_token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
    }
    if (data.refreshToken) {
      localStorage.setItem('refresh_token', data.refreshToken);
    }
    if (data.user?.groupKey) {
      localStorage.setItem('group_key', data.user.groupKey);
    }
    set({ user: data.user, token: data.token, isAuthenticated: true });
    connectSocket();
    return data;
  },

  updateUser: (user) => {
    localStorage.setItem('user', JSON.stringify(user));
    set({ user });
  },

  updateProfile: async (data) => {
    const result = await authService.updateProfile(data);
    set({ user: result.user });
    return result;
  },

  changePassword: async (currentPassword, newPassword) => {
    return await authService.changePassword(currentPassword, newPassword);
  },

  forgotPassword: async (email) => {
    return await authService.forgotPassword(email);
  },

  resetPassword: async (token, password) => {
    return await authService.resetPassword(token, password);
  },
}));
