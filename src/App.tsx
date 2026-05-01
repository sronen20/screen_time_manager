/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState, useRef, type FC } from 'react';
import { collection, doc, onSnapshot, updateDoc, setDoc, getDoc } from 'firebase/firestore';
import { db } from './lib/firebase';
import { DeviceState, User, DeviceId, AppSettings } from './types';
import { Monitor, Tv, Box, User as UserIcon, LogOut, Clock, CheckCircle2, AlertCircle, RotateCcw, Dices } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

// --- Utilities ---
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: 'anonymous',
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// --- Components ---

const DEVICE_ICONS = {
  pc: <Monitor className="w-12 h-12" id="icon-pc" />,
  tv: <Tv className="w-12 h-12" id="icon-tv" />,
  vr: <Box className="w-12 h-12" id="icon-vr" />,
};

const DEVICE_NAMES_HEBREW = {
  pc: 'מחשב',
  tv: 'טלוויזיה',
  vr: 'משקפי VR',
};

export default function App() {
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [devices, setDevices] = useState<Record<DeviceId, DeviceState | null>>({
    pc: null,
    tv: null,
    vr: null,
  });
  const [settings, setSettings] = useState<AppSettings>({ turnDuration: 30 });
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0); // Ticker to force re-renders for time accuracy
  const alarmedDevices = useRef<Set<string>>(new Set());

  // Global ticker
  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(interval);
  }, []);

  // Listen to settings
  useEffect(() => {
    const q = doc(db, 'settings', 'global');
    return onSnapshot(q, async (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data() as AppSettings;
        setSettings(data);
        
        // Auto-fix if someone left it at 1 minute (likely from testing)
        if (data.turnDuration === 1) {
          await updateDoc(doc(db, 'settings', 'global'), { turnDuration: 30 });
        }
      } else {
        // Initialize settings if they don't exist
        await setDoc(doc(db, 'settings', 'global'), { turnDuration: 30 });
      }
    }, (error) => {
      console.error("Settings listener error:", error);
    });
  }, []);

  // Initialize
  useEffect(() => {
    const saved = localStorage.getItem('screen_time_user') as User;
    if (saved === 'Yaara' || saved === 'Alon') {
      setSelectedUser(saved);
    }
    setLoading(false);
  }, []);

  // Alarm sound
  const playAlarm = () => {
    try {
      const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3');
      audio.play().catch(e => console.log('Audio play blocked:', e));
    } catch (e) {
      console.error('Audio error:', e);
    }
  };

  // Listen to devices
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'devices'), (snapshot) => {
      setDevices((prev) => {
        const newDevices = { ...prev };
        snapshot.forEach((doc) => {
          const data = doc.data() as DeviceState;
          newDevices[doc.id as DeviceId] = data;

          // Check for alarm (timer just reached 0)
          // Use current state of settings from the closure if possible, or we'll add it to deps
          const effectiveNow = settings.isParentalBreak && settings.parentalBreakStartTime 
            ? settings.parentalBreakStartTime 
            : Date.now();

          if (data.endTime && data.endTime <= effectiveNow && data.currentUser && !alarmedDevices.current.has(doc.id)) {
            playAlarm();
            alarmedDevices.current.add(doc.id);
          } else if (!data.currentUser || (data.endTime && data.endTime > effectiveNow)) {
            // Reset alarm tracking if device is released or restarted
            alarmedDevices.current.delete(doc.id);
          }
        });
        return newDevices;
      });
      
      // Ensure initial devices exist
      ensureInitialDevices(snapshot.docs.map(d => d.id));
    }, (error) => {
      console.error("Devices listener error:", error);
    });

    return unsub;
  }, [settings]); // Add settings to dependencies to use break-aware now

  const ensureInitialDevices = async (existingIds: string[]) => {
    const initialDevices: DeviceState[] = [
      { id: 'pc', name: 'PC', currentUser: null, nextTurn: null, endTime: null, lastUser: null, stopTime: null, isResumed: false },
      { id: 'tv', name: 'TV', currentUser: null, nextTurn: null, endTime: null, lastUser: null, stopTime: null, isResumed: false },
      { id: 'vr', name: 'VR', currentUser: null, nextTurn: null, endTime: null, lastUser: null, stopTime: null, isResumed: false },
    ];

    for (const d of initialDevices) {
      if (!existingIds.includes(d.id)) {
        try {
          await setDoc(doc(db, 'devices', d.id), d);
        } catch (err) {
          console.error(`Failed to create initial device ${d.id}`, err);
        }
      }
    }
  };

  const selectUserIdentity = (user: User) => {
    setSelectedUser(user);
    localStorage.setItem('screen_time_user', user);
  };

  // Main logic
  const now = settings.isParentalBreak && settings.parentalBreakStartTime 
    ? settings.parentalBreakStartTime 
    : Date.now();

  const handleToggleParentalBreak = async () => {
    const isStarting = !settings.isParentalBreak;
    const realNow = Date.now();

    try {
      if (isStarting) {
        await updateDoc(doc(db, 'settings', 'global'), {
          isParentalBreak: true,
          parentalBreakStartTime: realNow
        });
      } else {
        const breakStart = settings.parentalBreakStartTime || realNow;
        const duration = realNow - breakStart;
        
        // Shift all timers forward by the break duration
        const deviceIds: DeviceId[] = ['pc', 'tv', 'vr'];
        for (const id of deviceIds) {
          const device = devices[id];
          if (!device) continue;

          const updates: any = {};
          
          if (device.endTime) {
             updates.endTime = device.endTime + duration;
          }
          
          if (device.stopTime) {
             updates.stopTime = device.stopTime + duration;
          }

          if (Object.keys(updates).length > 0) {
            await updateDoc(doc(db, 'devices', id), updates);
          }
        }

        await updateDoc(doc(db, 'settings', 'global'), {
          isParentalBreak: false,
          parentalBreakStartTime: null
        });
      }
    } catch (error) {
      console.error("Parental break toggle failed:", error);
    }
  };

  const handleTakeDevice = async (deviceId: DeviceId) => {
    if (!selectedUser || settings.isParentalBreak) return;
    
    const device = devices[deviceId];
    if (!device) return;

    // Is the current user on a cooldown for THIS device?
    const cooldownDuration = 15 * 60 * 1000;
    const myCooldown = device.lastUser === selectedUser && device.stopTime && Date.now() < device.stopTime + cooldownDuration;

    // Check if already using something else (unless it's THIS device we are resuming)
    const currentlyUsing = (Object.values(devices) as (DeviceState | null)[]).find(d => 
      d && d.currentUser === selectedUser && d.id !== deviceId && d.endTime && d.endTime > Date.now()
    );

    if (currentlyUsing) {
      alert("כבר יש לך מכשיר תפוס!");
      return;
    }

    let endTime: number | null = null;
    let isResumed = false;

    if (myCooldown) {
      // Continuing play rule: time passed while on break counts against the original 30 mins
      if (device.endTime && device.endTime > Date.now()) {
        // Original 30 mins NOT UP YET - keep original endTime
        endTime = device.endTime;
        isResumed = true;
      } else {
        // 30 mins are UP - start a fresh 30 min timer (or stays at current behavior)
        const durationMs = settings.turnDuration * 60 * 1000;
        endTime = Date.now() + durationMs;
        isResumed = false;
      }
    } else {
      // Normal take - 30 minutes
      const durationMs = settings.turnDuration * 60 * 1000;
      endTime = Date.now() + durationMs;
      isResumed = false;

    }
    // Always wipe resume memory on OTHER devices when taking a device
    const otherDeviceIds: DeviceId[] = ['pc', 'tv', 'vr'];
    for (const id of otherDeviceIds) {
      if (id !== deviceId) {
        const d = devices[id];
        if (d && d.lastUser === selectedUser) {
          await updateDoc(doc(db, 'devices', id), {
            endTime: null,
            stopTime: null,
            lastUser: null
          });
        }
      }
    }

    const nextTurn = selectedUser === 'Yaara' ? 'Alon' : 'Yaara';

    try {
      await updateDoc(doc(db, 'devices', deviceId), {
        currentUser: selectedUser,
        nextTurn: nextTurn,
        endTime: endTime,
        lastUser: null,
        stopTime: null,
        isResumed: isResumed,
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('permission')) {
        alert('אין הרשאה');
      }
      handleFirestoreError(error, OperationType.UPDATE, `devices/${deviceId}`);
    }
  };

  const handleStopDevice = async (deviceId: DeviceId) => {
    try {
      await updateDoc(doc(db, 'devices', deviceId), {
        currentUser: null,
        // preserve endTime so they can resume within 15 mins if time left
        lastUser: selectedUser,
        stopTime: now, // Use frozen now if break is active
        isResumed: false,
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('permission')) {
        alert('רק מי שמשתמש יכול להפסיק');
      }
      handleFirestoreError(error, OperationType.UPDATE, `devices/${deviceId}`);
    }
  };

  // One-time reset logic for testing
  useEffect(() => {
    const doReset = async () => {
      if (localStorage.getItem('force_reset_v2')) return;
      
      const deviceIds: DeviceId[] = ['pc', 'tv', 'vr'];
      try {
        for (const id of deviceIds) {
          await updateDoc(doc(db, 'devices', id), {
            currentUser: null,
            nextTurn: null,
            endTime: null,
            lastUser: null,
            stopTime: null,
            isResumed: false
          });
        }
        await setDoc(doc(db, 'settings', 'global'), { turnDuration: 30 });
        localStorage.setItem('force_reset_v2', 'true');
      } catch (e) {
        console.error("Reset failed", e);
      }
    };
    doReset();
  }, []);

  const handleResetAll = async () => {
    if (!confirm('בטוח/ה שרוצים לאפס את כל המשחק?')) return;
    setLoading(true);
    const deviceIds: DeviceId[] = ['pc', 'tv', 'vr'];
    try {
      // Reset all devices in Firestore
      for (const id of deviceIds) {
        await updateDoc(doc(db, 'devices', id), {
          currentUser: null,
          endTime: null,
          nextTurn: null,
          lastUser: null,
          stopTime: null,
          isResumed: false
        });
      }
      
      // Reset settings in Firestore
      await setDoc(doc(db, 'settings', 'global'), { 
        turnDuration: 30,
        isParentalBreak: false,
        parentalBreakStartTime: null
      });
      
      // Clear local state
      setSelectedUser(null);
      localStorage.removeItem('screen_time_user');
      localStorage.removeItem('force_reset_v2');
      
      alert('המשחק אותחל בהצלחה!');
      // Force reload to clear any memory states
      window.location.reload();
    } catch (err) {
      console.error("Reset failed:", err);
      alert('שגיאה באיפוס');
      setLoading(false);
    }
  };

  const [isRolling, setIsRolling] = useState<Record<DeviceId, boolean>>({
    pc: false, tv: false, vr: false
  });
  const [rollResult, setRollResult] = useState<Record<DeviceId, number | null>>({
    pc: null, tv: null, vr: null
  });

  const handleDiceDuel = async (deviceId: DeviceId, choice: 'even' | 'odd') => {
    if (!selectedUser || isRolling[deviceId]) return;
    
    setIsRolling(prev => ({ ...prev, [deviceId]: true }));
    setRollResult(prev => ({ ...prev, [deviceId]: null }));

    // Wait 3 seconds for animation
    setTimeout(async () => {
      const roll = Math.floor(Math.random() * 6) + 1;
      const isEven = roll % 2 === 0;
      const match = (choice === 'even' && isEven) || (choice === 'odd' && !isEven);
      
      const winner = match ? selectedUser : (selectedUser === 'Yaara' ? 'Alon' : 'Yaara');
      
      // Step 1: Show the result first
      setRollResult(prev => ({ ...prev, [deviceId]: roll }));
      setIsRolling(prev => ({ ...prev, [deviceId]: false }));

      // Step 2: Delay the Turn Update so user sees the result for 2 seconds first
      setTimeout(async () => {
        const durationMs = 30 * 60 * 1000; // Force 30 minutes
        const endTime = Date.now() + durationMs;
        const nextTurn = winner === 'Yaara' ? 'Alon' : 'Yaara';

        try {
          await updateDoc(doc(db, 'devices', deviceId), {
            currentUser: winner,
            nextTurn: nextTurn,
            endTime: endTime,
            lastUser: null,
            stopTime: null,
            isResumed: false,
          });

          // Step 3: Wait a bit more then clear result and logout
          setTimeout(() => {
            setRollResult(prev => ({ ...prev, [deviceId]: null }));
            setSelectedUser(null);
            localStorage.removeItem('screen_time_user');
          }, 2000);
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `devices/${deviceId}`);
        }
      }, 2000);
    }, 3000);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 text-gray-900 font-sans" dir="rtl" id="loading-screen">
        <motion.div 
          animate={{ rotate: 360 }}
          transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
          className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full"
          id="loading-spinner"
        />
      </div>
    );
  }

  if (!selectedUser) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 bg-gray-50 font-sans text-center" dir="rtl" id="identity-screen">
        <h2 className="text-4xl font-bold mb-12 text-gray-900" id="identity-title">מי את/ה?</h2>
        <div className="grid grid-cols-1 gap-6 w-full max-w-sm" id="identity-options">
          <button 
            onClick={() => selectUserIdentity('Yaara')}
            className="bg-pink-100 hover:bg-pink-200 text-pink-700 py-8 px-6 rounded-3xl shadow-md transition-all active:scale-95 text-3xl font-bold flex flex-col items-center gap-4"
            id="select-yaara"
          >
            <div className="w-20 h-20 bg-pink-500 rounded-full flex items-center justify-center text-white" id="yaara-avatar">י</div>
            יערה
          </button>
          <button 
            onClick={() => selectUserIdentity('Alon')}
            className="bg-blue-100 hover:bg-blue-200 text-blue-700 py-8 px-6 rounded-3xl shadow-md transition-all active:scale-95 text-3xl font-bold flex flex-col items-center gap-4"
            id="select-alon"
          >
            <div className="w-20 h-20 bg-blue-500 rounded-full flex items-center justify-center text-white" id="alon-avatar">א</div>
            אלון
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 font-sans p-4 pb-12" dir="rtl" id="app-main">
      <header className="flex justify-between items-center mb-8 bg-white p-4 rounded-2xl shadow-sm" id="header">
        <div className="flex items-center gap-3" id="user-info">
          <div className={cn(
            "w-10 h-10 rounded-full flex items-center justify-center text-white font-bold",
            selectedUser === 'Yaara' ? 'bg-pink-500' : 'bg-blue-500'
          )} id="current-user-avatar">
            {selectedUser[0]}
          </div>
          <div className="flex flex-col">
            <span className="text-xl font-bold leading-tight" id="current-user-name">שלום, {selectedUser}!</span>
          </div>
        </div>
        <div className="flex items-center gap-4" id="header-actions">
          <button 
            onClick={handleResetAll}
            className="flex items-center gap-2 bg-red-50 text-red-600 px-4 py-2 rounded-xl border border-red-100 hover:bg-red-100 transition-colors font-bold text-sm"
            title="איפוס כל המשחק"
            id="reset-all-btn"
          >
            <RotateCcw className="w-4 h-4" />
            אתחל הכל
          </button>

            <button 
            onClick={handleToggleParentalBreak}
            className={cn(
              "flex items-center gap-2 px-4 py-2 rounded-xl border font-bold text-sm transition-all shadow-sm active:scale-95 relative z-[70]",
              settings.isParentalBreak 
                ? "bg-orange-500 text-white border-orange-600 shadow-orange-200" 
                : "bg-white text-orange-600 border-orange-100 hover:bg-orange-50"
            )}
            title="הפסקת הורים"
            id="parental-break-btn"
          >
            <AlertCircle className={cn("w-4 h-4", settings.isParentalBreak && "animate-pulse")} />
            הפסקת הורים
          </button>
          
          <button 
            onClick={() => { setSelectedUser(null); localStorage.removeItem('screen_time_user'); }}
            className="text-gray-400 p-2 hover:bg-gray-100 rounded-xl transition-colors border border-gray-100"
            title="החלף משתמש"
            id="change-user-btn"
          >
            <UserIcon className="w-6 h-6" />
          </button>
        </div>
      </header>

      <main className="space-y-6 max-w-lg mx-auto relative" id="device-list">
        {(['pc', 'tv', 'vr'] as DeviceId[]).map((id) => {
          const device = devices[id];
          const isAnyDeviceActiveForMe = (Object.values(devices) as (DeviceState | null)[]).some(d => 
            d && d.currentUser === selectedUser && d.endTime && d.endTime > now
          );

          return (
            <DeviceCard 
              key={id} 
              state={device} 
              selectedUser={selectedUser!} 
              settings={settings}
              now={now} // Pass the central now
              onTake={() => handleTakeDevice(id)}
              onStop={() => handleStopDevice(id)}
              onDiceDuel={(choice) => handleDiceDuel(id, choice)}
              isRolling={isRolling[id]}
              rollResult={rollResult[id]}
              id={id}
              disabled={settings.isParentalBreak || (isAnyDeviceActiveForMe && (!device || device.currentUser !== selectedUser))}
            />
          );
        })}
      </main>

      <div className="mt-8 text-center text-gray-400 text-sm" id="footer">
        ניהול זמן מסך - משפחת גל
      </div>

      <AnimatePresence>
        {settings.isParentalBreak && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] flex items-center justify-center p-6 text-center"
            id="parental-break-overlay"
          >
            <motion.div 
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              className="bg-white rounded-3xl p-8 max-w-sm w-full shadow-2xl flex flex-col items-center gap-6"
            >
              <div className="w-20 h-20 bg-orange-100 rounded-full flex items-center justify-center text-orange-600">
                <AlertCircle className="w-12 h-12 animate-pulse" />
              </div>
              <div className="space-y-2">
                <h2 className="text-3xl font-black text-gray-900 leading-tight">אין עכשיו מסך ימכורים</h2>
                <p className="text-gray-500 text-lg font-bold">לכו תגעו בדשה</p>
              </div>
              <div className="w-full h-1 bg-gray-100 rounded-full overflow-hidden">
                <motion.div 
                  className="h-full bg-orange-500"
                  animate={{ x: ["-100%", "100%"] }}
                  transition={{ repeat: Infinity, duration: 2, ease: "linear" }}
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

interface DeviceCardProps {
  state: DeviceState | null;
  selectedUser: User;
  now: number; // Add now prop
  onTake: () => void | Promise<void>;
  onStop: () => void | Promise<void>;
  onDiceDuel: (choice: 'even' | 'odd') => void | Promise<void>;
  isRolling: boolean;
  rollResult: number | null;
  settings: AppSettings;
  id: DeviceId;
  disabled?: boolean;
}

const DeviceCard: FC<DeviceCardProps> = ({ state, selectedUser, now, onTake, onStop, onDiceDuel, isRolling, rollResult, settings, id, disabled }) => {
  const [fakeDice, setFakeDice] = useState(1);
  const [showDiceOptions, setShowDiceOptions] = useState(false);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isRolling) {
      interval = setInterval(() => {
        setFakeDice(Math.floor(Math.random() * 6) + 1);
      }, 100);
    }
    return () => clearInterval(interval);
  }, [isRolling]);

  if (!state) return null;

  // Compute timers directly during render
  let timeLeft: string | null = null;
  let isExpiring = false;
  let cooldownLeft: { user: User, time: string } | null = null;
  let isOvertime = false;

  if (state.endTime) {
    const diff = state.endTime - now;
    if (diff <= 0) {
      isOvertime = state.currentUser !== null && !state.isResumed;
      const absDiff = Math.abs(diff);
      const minutes = Math.floor(absDiff / 60000);
      const seconds = Math.floor((absDiff % 60000) / 1000);
      timeLeft = `+${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    } else {
      const minutes = Math.floor(diff / 60000);
      const seconds = Math.floor((diff % 60000) / 1000);
      timeLeft = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
      isExpiring = diff < 5 * 60 * 1000;
    }
  }

  if (state.lastUser && state.stopTime) {
    const diff = (state.stopTime + 15 * 60 * 1000) - now;
    if (diff > 0) {
      const minutes = Math.floor(diff / 60000);
      const seconds = Math.floor((diff % 60000) / 1000);
      cooldownLeft = { 
        user: state.lastUser, 
        time: `${minutes}:${seconds.toString().padStart(2, '0')}` 
      };
    }
  }

  const myCooldown = cooldownLeft?.user === selectedUser;
  const otherCooldown = cooldownLeft && cooldownLeft.user !== selectedUser;
  const isCooldown = !!cooldownLeft;
  
  const isActive = state.currentUser !== null;
  const isMine = state.currentUser === selectedUser;
  const isMineOnPause = !isActive && state.lastUser === selectedUser && state.endTime !== null && state.endTime > now;

  const isTimerActive = state.currentUser !== null && !state.isResumed && state.endTime && state.endTime > now;
  // Redefine isOvertime more strictly for status text
  const isOvertimeActive = state.currentUser !== null && !state.isResumed && state.endTime && state.endTime <= now;

  // Status message
  let statusText = '';
  let statusColor = '';
  
  const currentUserName = state.currentUser === 'Yaara' ? 'יערה' : 'אלון';
  const userAction = state.currentUser === 'Yaara' ? 'משתמשת' : 'משתמש';
  const userOvertime = state.currentUser === 'Yaara' ? 'חורגת' : 'חורג';

  if (isTimerActive) {
    statusText = `${currentUserName} ${userAction}`;
    statusColor = state.currentUser === 'Yaara' ? 'text-pink-600' : 'text-blue-600';
  } else if (state.isResumed && isActive && !isMine) {
    statusText = `${currentUserName} ${userAction} (אפשר לקחת)`;
    statusColor = state.currentUser === 'Yaara' ? 'text-pink-400' : 'text-blue-400';
  } else if (isOvertimeActive) {
    statusText = `${currentUserName} ${userOvertime}`;
    statusColor = 'text-red-500 font-bold animate-pulse';
  } else if (myCooldown) {
    statusText = `הפסקה (${cooldownLeft!.time})`;
    statusColor = 'text-orange-600';
  } else if (otherCooldown) {
    const otherName = cooldownLeft.user === 'Yaara' ? 'יערה' : 'אלון';
    statusText = `${otherName} בהפסקה (${cooldownLeft.time})`;
    statusColor = 'text-orange-400';
  } else {
    statusText = 'פנוי';
    statusColor = 'text-green-600';
  }

  return (
    <motion.div 
      layout
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(
        "bg-white rounded-3xl p-6 shadow-md border flex flex-col gap-4 transition-colors",
        isOvertime ? "border-red-200 bg-red-50/30" : "border-gray-100"
      )}
      id={`card-${id}`}
    >
      <div className="flex justify-between items-start" id={`card-header-${id}`}>
        <div className="flex items-center gap-4" id={`card-title-group-${id}`}>
          <div className={cn(
            "p-3 rounded-2xl",
            isActive ? (state.currentUser === 'Yaara' ? 'bg-pink-50 text-pink-500' : 'bg-blue-50 text-blue-500') : (isCooldown ? 'bg-orange-50 text-orange-500' : 'bg-gray-100 text-gray-500')
          )} id={`card-icon-bg-${id}`}>
            {DEVICE_ICONS[id]}
          </div>
          <div>
            <h3 className="text-2xl font-bold text-gray-900" id={`card-label-${id}`}>{DEVICE_NAMES_HEBREW[id]}</h3>
            <p className={cn("text-lg font-medium", statusColor)} id={`card-status-${id}`}>{statusText}</p>
          </div>
        </div>
        
        {timeLeft && isActive && (
          <div className={cn(
            "flex flex-col items-end",
            isOvertime ? "text-red-600" : (isExpiring ? "text-red-500 animate-pulse" : "text-gray-900")
          )} id={`card-timer-${id}`}>
            <div className="flex items-center gap-1 text-sm opacity-60" id={`timer-label-${id}`}>
              <Clock className="w-4 h-4" />
              <span>{isOvertime ? 'זמן חריגה:' : 'זמן נותר:'}</span>
            </div>
            <span className="text-3xl font-mono font-bold leading-none" id={`timer-value-${id}`}>{timeLeft}</span>
          </div>
        )}
      </div>

      <div className="mt-2" id={`card-actions-${id}`}>
        <div className="mb-3">
          {isRolling && (
            <div className="flex flex-col items-center justify-center p-6 bg-purple-50 rounded-xl border border-purple-200 animate-pulse">
              <Dices className="w-12 h-12 text-purple-600 mb-2 animate-spin" />
              <span className="text-4xl font-black text-purple-600 font-mono">{fakeDice}</span>
              <p className="text-sm text-purple-500 font-bold mt-2">מטיל קובייה...</p>
            </div>
          )}

          {rollResult !== null && (
            <div className="flex flex-col items-center justify-center p-6 bg-green-50 rounded-xl border border-green-200 animate-bounce">
              <span className="text-sm text-green-600 font-bold mb-1">התוצאה:</span>
              <span className="text-6xl font-black text-green-600 font-mono">{rollResult}</span>
            </div>
          )}
        </div>

        {isMine ? (
          <div className="flex flex-col gap-3" id={`active-actions-${id}`}>
            <div className={cn(
              "w-full py-4 px-6 rounded-2xl flex items-center justify-center gap-3 font-bold",
              isOvertime ? "bg-red-100 text-red-700 border border-red-200" : "bg-green-50 text-green-700 border border-green-200"
            )} id={`card-status-badge-${id}`}>
              {isOvertime ? (
                <>
                  <AlertCircle className="w-6 h-6" />
                  נגמר הזמן
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-6 h-6" />
                  תורך
                </>
              )}
            </div>
            
            <button 
              onClick={onStop}
              className="w-full py-4 rounded-xl bg-red-100 text-red-600 font-bold hover:bg-red-200 transition-colors flex items-center justify-center gap-2"
              id={`stop-btn-${id}`}
            >
              <LogOut className="w-5 h-5 rotate-180" />
              סיימתי
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {!isActive && !isCooldown && !showDiceOptions && !isRolling && rollResult === null && (
              <button 
                disabled={disabled || isActive}
                onClick={() => setShowDiceOptions(true)}
                className={cn(
                  "w-full py-3 rounded-xl font-bold transition-colors flex items-center justify-center gap-2 border",
                  (disabled || isActive)
                    ? "bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed"
                    : "bg-purple-50 text-purple-600 border-purple-100 hover:bg-purple-100"
                )}
                id={`show-dice-btn-${id}`}
              >
                <Dices className="w-5 h-5" />
                הגרלת קובייה
              </button>
            )}

            <AnimatePresence>
              {showDiceOptions && (
                <motion.div 
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="flex flex-col gap-2 overflow-hidden"
                  id={`dice-options-${id}`}
                >
                  <p className="text-center text-sm text-purple-600 font-medium">בחרו אפשרות:</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button 
                      onClick={() => { onDiceDuel('even'); setShowDiceOptions(false); }}
                      className="py-3 rounded-xl bg-purple-500 text-white font-bold hover:bg-purple-600 active:scale-95 transition-all shadow-md"
                    >
                      זוגי
                    </button>
                    <button 
                      onClick={() => { onDiceDuel('odd'); setShowDiceOptions(false); }}
                      className="py-3 rounded-xl bg-purple-400 text-white font-bold hover:bg-purple-500 active:scale-95 transition-all shadow-md"
                    >
                      אי-זוגי
                    </button>
                  </div>
                  <button 
                    onClick={() => setShowDiceOptions(false)}
                    className="text-xs text-gray-400 underline py-1"
                  >
                    ביטול
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            <button 
              disabled={disabled || (isActive && !isMine)}
              onClick={onTake}
              className={cn(
                "w-full py-5 rounded-2xl text-2xl font-bold shadow-lg transition-all active:scale-95",
                (!disabled && (!isActive || isMine))
                  ? (selectedUser === 'Yaara' ? "bg-pink-500 text-white hover:bg-pink-600" : "bg-blue-500 text-white hover:bg-blue-600")
                  : "bg-gray-200 text-gray-400 cursor-not-allowed shadow-none"
              )}
              id={`take-btn-${id}`}
            >
              {isMineOnPause ? 'להמשיך (זמן עובר)' : 'לקחת'}
            </button>
          </div>
        )}
      </div>
    </motion.div>
  );
}
