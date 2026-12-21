import { API } from '../api/api';
import useAuthStore from '../store/useAuthStore';

/** Server tokenini bekor qilib, tarmoq xatosida ham joriy brauzerdan chiqadi. */
export async function logoutCurrentSession(): Promise<void> {
  const { token, logout } = useAuthStore.getState();

  try {
    if (token) {
      await API.post('/logout', null, {
        timeout: 10_000,
        skipDataSync: true,
        silentError: true,
      });
    }
  } catch {
    // Server ishlamasa ham lokal sessiyani yopamiz.
  } finally {
    logout();
  }
}
