import {useEffect,useRef} from 'react';
export function useDialogFocus(){
  const ref=useRef(null);
  useEffect(()=>{const previous=document.activeElement,node=ref.current;node?.focus();
    const trap=event=>{if(event.key!=='Tab')return;const items=[...node.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')];
      const first=items[0],last=items.at(-1);
      if(!first){event.preventDefault();return;}
      if(event.shiftKey&&(document.activeElement===first||document.activeElement===node)){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&(document.activeElement===last||document.activeElement===node)){event.preventDefault();first.focus();}
    };node?.addEventListener('keydown',trap);return()=>{node?.removeEventListener('keydown',trap);previous?.focus();};
  },[]);return ref;
}
