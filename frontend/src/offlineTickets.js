



const DATABASE='miticketing-private-offline';
const STORE='ticket-wallet';
// Version the encrypted snapshot so clients cannot revive reservation artifacts
// cached before the wallet's admission-history filtering was corrected.
const RECORD='wallet-v3:';
let walletGeneration = 0;

export async function encryptTickets(tickets,key,cryptoProvider=crypto){
  const iv=cryptoProvider.getRandomValues(new Uint8Array(12));
  const plaintext=new TextEncoder().encode(JSON.stringify(tickets));
  const ciphertext=await cryptoProvider.subtle.encrypt({name:'AES-GCM',iv},key,plaintext);
  return{iv:iv.buffer,ciphertext};
}

export async function decryptTickets(payload,key,cryptoProvider=crypto){
  const plaintext=await cryptoProvider.subtle.decrypt({name:'AES-GCM',iv:payload.iv},key,payload.ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext));
}

function openDatabase(){return new Promise((resolve,reject)=>{const request=indexedDB.open(DATABASE,1);request.onupgradeneeded=()=>request.result.createObjectStore(STORE);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}
function complete(transaction){return new Promise((resolve,reject)=>{transaction.oncomplete=()=>resolve();transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error)})}
function readRecord(database,key){return new Promise((resolve,reject)=>{const request=database.transaction(STORE).objectStore(STORE).get(key);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}

export async function cacheTicketWallet(userId,tickets){
  if(!userId) return;
  const generation = walletGeneration;
  const database=await openDatabase();
  try{
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const payload=await encryptTickets(tickets,key);
    if(generation !== walletGeneration) return;
    const transaction=database.transaction(STORE,'readwrite');
    const store=transaction.objectStore(STORE);
    store.delete('key');store.delete('current-wallet-v2');
    store.put(key,`key:${userId}`);store.put(payload,RECORD+userId);
    await complete(transaction);
  }finally{database.close()}
}

export async function loadCachedTicketWallet(userId){
  if(!userId) return [];
  const database=await openDatabase();
  try{
    const key=await readRecord(database,`key:${userId}`);
    const payload=await readRecord(database,RECORD+userId);
    if(!key||!payload)return[];
    return await decryptTickets(payload,key);
  }catch{return[]}
  finally{database.close()}
}

export async function clearCachedTicketWallet(){
  walletGeneration++;
  const database=await openDatabase();
  try{const transaction=database.transaction(STORE,'readwrite');transaction.objectStore(STORE).clear();await complete(transaction)}finally{database.close()}
}
