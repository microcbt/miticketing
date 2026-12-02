

const KEY='miticketing-nonsensitive-actions';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const browserQueueStorage={load:async()=>{try{return JSON.parse(localStorage.getItem(KEY)??'[]')}catch{return[]}},save:async items=>localStorage.setItem(KEY,JSON.stringify(items.slice(-100)))};
export async function enqueueAction(action,storage=browserQueueStorage){if(!UUID.test(action.resourceId))throw new Error('Invalid queued resource identifier');const items=await storage.load();if(!items.some(item=>item.kind===action.kind&&item.resourceId===action.resourceId))items.push(action);await storage.save(items)}
export async function flushActions(storage=browserQueueStorage,fetcher=fetch){const items=await storage.load();const remaining=[];for(const item of items){try{const response=await fetcher(`/api/v1/notifications/${item.resourceId}/read`,{method:'POST',credentials:'include'});if(!response.ok&&response.status>=500)remaining.push(item)}catch{remaining.push(item)}}await storage.save(remaining)}
