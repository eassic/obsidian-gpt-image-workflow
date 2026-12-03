// Only preparation may be replayed: this boundary must stay before filling/sending.
export async function prepareCopySession(session, prepare, reconnect, onRetry = async()=>{}) {
  for(let attempt=0;attempt<2;attempt++){
    try { await prepare(session); return session; }
    catch(error){
      if(attempt || !/Target .*closed|page.*closed|browser.*closed|ERR_ABORTED|disconnected/i.test(error.message))throw error;
      await onRetry(error);
      await session.close().catch(()=>{});
      session=await reconnect();
    }
  }
}
