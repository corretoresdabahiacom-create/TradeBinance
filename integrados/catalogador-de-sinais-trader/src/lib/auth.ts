import { initializeApp } from "firebase/app";
import { 
  getAuth, 
  signInWithPopup, 
  GoogleAuthProvider, 
  onAuthStateChanged, 
  signOut, 
  User 
} from "firebase/auth";
import firebaseConfig from "../../firebase-applet-config.json";
import { Signal } from "../types";

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope("https://www.googleapis.com/auth/calendar.events");

let isSigningIn = false;
let cachedAccessToken: string | null = null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error("Não foi possível obter o token OAuth do Google");
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    console.error("Erro no login com Google:", error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logoutGoogle = async () => {
  await signOut(auth);
  cachedAccessToken = null;
};

// Create a real event in Google Calendar API or fallback to template link
export async function scheduleInGoogleCalendar(signal: Signal): Promise<{ success: boolean; message: string; url?: string }> {
  const token = await getAccessToken();
  
  // Calculate start & end times (5 min duration)
  const now = new Date();
  const [hours, mins] = signal.time.split(":").map(Number);
  const eventDate = new Date(now);
  eventDate.setHours(hours, mins, 0, 0);
  
  // If event time already passed today, set for tomorrow
  if (eventDate.getTime() < now.getTime() - 60000) {
    eventDate.setDate(eventDate.getDate() + 1);
  }
  
  const endDate = new Date(eventDate.getTime() + (signal.timeframe === "M1" ? 60000 : signal.timeframe === "M5" ? 300000 : 900000));
  
  const title = `🚨 SINAL ${signal.direction} - ${signal.pair} (${signal.timeframe})`;
  const description = `📈 Operação Manual na IQ Option\n` +
    `Par de Moedas: ${signal.pair}\n` +
    `Direção: ${signal.direction === "CALL" ? "🟢 COMPRA (CALL)" : "🔴 VENDA (PUT)"}\n` +
    `Timeframe: ${signal.timeframe}\n` +
    `Probabilidade IA: ${signal.assertiveness}%\n` +
    `Confluências: ${signal.reasons.join("; ")}\n\n` +
    `Formato IQ: ${signal.iqFormatFull}`;

  // If we have a direct OAuth bearer token, call Google Calendar REST API
  if (token) {
    try {
      const res = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          summary: title,
          description: description,
          start: { dateTime: eventDate.toISOString() },
          end: { dateTime: endDate.toISOString() },
          reminders: {
            useDefault: false,
            overrides: [
              { method: "popup", minutes: 5 } // 5 minutes advance alert!
            ]
          }
        })
      });

      if (res.ok) {
        const data = await res.json();
        return { success: true, message: "✅ Agendado diretamente no seu Google Agenda com alerta prévio de 5 minutos!", url: data.htmlLink };
      }
    } catch (e) {
      console.warn("REST API fail, falling back to Web Template Link", e);
    }
  }

  // Fallback to Web Render Link (guaranteed to work in new tab)
  const formatIsoClean = (d: Date) => d.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const startStr = formatIsoClean(eventDate);
  const endStr = formatIsoClean(endDate);
  
  const templateLink = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&dates=${startStr}/${endStr}&details=${encodeURIComponent(description)}`;

  return { 
    success: true, 
    message: "Abre link de agendamento do Google Agenda (Faça login com Google para agendamento direto em 1 clique)", 
    url: templateLink 
  };
}
