'use strict';

var SharedPeriodSession=(()=>{
 function mount(root){
  let load=null,pending=null,destroyed=false;
  const panel=SharedPanelUI.mountPeriod(root,async(key,start,end)=>{
   if(!load)return null;
   const request=pending=load(key,start,end);
   const result=await request;
   if(request!==pending)return null;
   pending=null;
   return recheck()?result:null;
  });
  const boundary=SharedPeriodBoundary.create(panel.isLoadCurrent);
  function close(){
   pending=null;
   load=null;
   boundary.close();
   if(!destroyed)panel.revoke();
  }
  function open(catalog,visible,...sources){
   if(destroyed)return false;
   pending=null;
   boundary.open(catalog,visible,...sources);
   const view=boundary.view();
   if(!view){close();return false;}
   load=view.load;
   panel.setCatalog(view.rows);
   return true;
  }
  function recheck(){
   if(!load)return false;
   // У каждого открытия свой load, даже при тех же ключах и поколении.
   const opening=load,view=boundary.view();
   if(load!==opening)return false;
   if(!view){close();return false;}
   // После выдачи эта проверка также убирает устаревшие интервалы.
   panel.isLoadCurrent();
   return true;
  }
  function destroy(){
   destroyed=true;
   close();
   panel.destroy();
  }
  return Object.freeze({open,recheck,close,destroy});
 }
 return Object.freeze({mount});
})();
