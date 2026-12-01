import {
  Holding,
  TargetAllocation,
  PortfolioAnalysis,
  ApiErrorResponse,
  SaveHoldingResponse,
  ChatMessage,
  ChatResponse,
  User,
} from '../types';

/**
 * Relative by default: in dev, Vite proxies /api to Express (:4000); in production,
 * Express serves this app and the API from the same origin. Set VITE_API_BASE_URL only
 * if the API is hosted on a different domain.
 */
export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL || '/api';

export class ApiClientError extends Error {
  code: string;
  details?: Array<{ field?: string; issue?: string }>;

  constructor(message: string, code: string = 'API_ERROR', details?: Array<{ field?: string; issue?: string }>) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Called when a data request comes back 401 (session expired, logged out on another device,
 * account deleted). The AuthProvider registers it and sends the user to the login page.
 * Auth endpoints are excluded: a wrong password on /auth/login is not "logged out".
 */
let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE_URL.replace(/\/$/, '')}${endpoint}`;
  
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...options.headers,
  };

  try {
    // The session is an httpOnly cookie: the browser attaches it; page code never sees it.
    const response = await fetch(url, { ...options, headers, credentials: 'include' });
    if (response.status === 401 && !endpoint.startsWith('/auth/')) unauthorizedHandler?.();
    // A non-JSON body (e.g. the dev proxy's error page when Express is not running)
    // must not surface as a cryptic "Unexpected token <" parse error.
    const data = await response.json().catch(() => null);

    if (data === null) {
      throw new ApiClientError(
        response.ok
          ? 'The API returned an unexpected response.'
          : `Cannot reach the PortfolioIQ API (HTTP ${response.status}). Is the backend running on port 4000?`,
        'NETWORK_ERROR'
      );
    }

    if (!response.ok) {
      const errorData = data as ApiErrorResponse;
      const message = errorData?.error?.message || `HTTP Request failed with status ${response.status}`;
      const code = errorData?.error?.code || 'UNKNOWN_ERROR';
      const details = errorData?.error?.details;
      throw new ApiClientError(message, code, details);
    }

    return data as T;
  } catch (err) {
    if (err instanceof ApiClientError) {
      throw err;
    }
    // fetch() itself rejected: offline, DNS failure, CORS, server down.
    throw new ApiClientError('Cannot reach the PortfolioIQ API. Check that the backend is running.', 'NETWORK_ERROR');
  }
}

const post = <T>(endpoint: string, body?: unknown) =>
  request<T>(endpoint, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

/** Accounts. The session cookie is set and cleared by the server. */
export const authApi = {
  me: async (): Promise<User> => (await request<{ user: User }>('/auth/me', { method: 'GET' })).user,
  signup: async (email: string, password: string): Promise<User> =>
    (await post<{ user: User }>('/auth/signup', { email, password })).user,
  login: async (email: string, password: string): Promise<User> =>
    (await post<{ user: User }>('/auth/login', { email, password })).user,
  logout: () => post<{ status: string }>('/auth/logout'),
  logoutAll: () => post<{ status: string }>('/auth/logout-all'),
  verifyEmail: async (token: string): Promise<User> => (await post<{ user: User }>('/auth/verify-email', { token })).user,
  resendVerification: () => post<{ status: string; alreadyVerified?: boolean }>('/auth/resend-verification'),
  forgotPassword: (email: string) => post<{ status: string; message: string }>('/auth/forgot-password', { email }),
  resetPassword: async (token: string, password: string): Promise<User> =>
    (await post<{ user: User }>('/auth/reset-password', { token, password })).user,
  deleteAccount: (password: string) =>
    request<{ status: string; message: string }>('/auth/me', { method: 'DELETE', body: JSON.stringify({ password }) }),
};

export const api = {
  /**
   * Fetch all raw holdings stored for the portfolio
   */
  getHoldings: async (): Promise<Holding[]> => {
    const res = await request<{ holdings: Holding[] }>('/holdings', { method: 'GET' });
    return res.holdings || [];
  },

  /**
   * Add or update a stock holding
   */
  saveHolding: async (payload: {
    stockSymbol: string;
    quantity: number;
    avgBuyPrice: number;
  }): Promise<SaveHoldingResponse> => {
    const res = await request<{ status: string; message: string; holding: Holding; warnings?: string[] }>('/holdings', {
      method: 'POST',
      body: JSON.stringify({
        stockSymbol: payload.stockSymbol.trim().toUpperCase(),
        quantity: Number(payload.quantity),
        avgBuyPrice: Number(payload.avgBuyPrice),
      }),
    });
    return { holding: res.holding, warnings: res.warnings };
  },

  /**
   * Delete a stock holding by symbol
   */
  deleteHolding: async (stockSymbol: string): Promise<void> => {
    const symbol = encodeURIComponent(stockSymbol.trim().toUpperCase());
    await request<{ status: string; message: string; stockSymbol: string }>(`/holdings/${symbol}`, {
      method: 'DELETE',
    });
  },

  /**
   * Fetch all configured target allocations
   */
  getTargets: async (): Promise<TargetAllocation[]> => {
    const res = await request<{ targets: TargetAllocation[] }>('/targets', { method: 'GET' });
    return res.targets || [];
  },

  /**
   * Save array of target allocations
   */
  saveTargets: async (targets: Array<{ category: string; targetPercent: number }>): Promise<TargetAllocation[]> => {
    const res = await request<{ status: string; message: string; targets: TargetAllocation[] }>('/targets', {
      method: 'POST',
      body: JSON.stringify({
        targets: targets.map((t) => ({
          category: t.category.trim(),
          targetPercent: Number(t.targetPercent),
        })),
      }),
    });
    return res.targets || [];
  },

  /**
   * Execute full portfolio analysis and return valuation, risk & AI summary
   */
  getAnalysis: async (): Promise<PortfolioAnalysis> => {
    return await request<PortfolioAnalysis>('/analysis', { method: 'GET' });
  },

  /**
   * Ask PortfolioIQ: send the conversation (the server keeps no history) and get the
   * assistant's reply, plus a what-if scenario when one was computed.
   */
  chat: async (messages: ChatMessage[]): Promise<ChatResponse> => {
    return await request<ChatResponse>('/chat', {
      method: 'POST',
      body: JSON.stringify({ messages }),
    });
  },
};
