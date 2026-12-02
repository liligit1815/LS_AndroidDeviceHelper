import {createContext,useContext} from 'react';

// Keep the context identity separate from the hot-reloaded provider module.
export const RuntimeContext=createContext(null);
export const useRuntime=()=>useContext(RuntimeContext);
