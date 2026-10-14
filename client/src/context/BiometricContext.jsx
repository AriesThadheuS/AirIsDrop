import React, { createContext, useContext, useState, useEffect } from 'react';
const BiometricContext = createContext(null);
export function BiometricProvider({ children }) {
  const [profile, setProfile] = useState(null);
  useEffect(() => {
    const s = localStorage.getItem('airisdrop_hand_profile');
    if (s) setProfile(JSON.parse(s));
  }, []);
  const register = (d) => { setProfile(d); localStorage.setItem('airisdrop_hand_profile', JSON.stringify(d)); };
  const clearP = () => { setProfile(null); localStorage.removeItem('airisdrop_hand_profile'); };
  return React.createElement(BiometricContext.Provider, { value: { handProfile: profile, registerHandProfile: register, clearHandProfile: clearP, isHandRegistered: !!profile } }, children);
}
export const useBiometric = () => useContext(BiometricContext);
