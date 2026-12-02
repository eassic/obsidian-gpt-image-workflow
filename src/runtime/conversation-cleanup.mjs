export function conversationIds(urls) {
  return [...new Set(urls)].map(url => {
    const match = String(url).match(/^https:\/\/chatgpt\.com\/c\/([a-f0-9-]{36})$/i);
    if (!match) throw new Error('只能删除本任务记录的ChatGPT会话链接');
    return match[1];
  });
}
export async function deleteTaskConversations(page, urls) {
  const ids = conversationIds(urls);
  return page.evaluate(async ids => {
    const session = await fetch('/api/auth/session', {credentials:'include',signal:AbortSignal.timeout(15000)}).then(r=>r.ok?r.json():{}).catch(()=>({}));
    const headers = {'Content-Type':'application/json'};
    if (session.accessToken) headers.Authorization = 'Bearer ' + session.accessToken;
    const results=[];
    for (const id of ids) {
      const response=await fetch('/backend-api/conversation/'+id, {method:'PATCH',credentials:'include',signal:AbortSignal.timeout(30000),headers,body:JSON.stringify({is_visible:false})});
      if (!response.ok) throw new Error('删除本任务会话失败：HTTP '+response.status);
      const result=await response.json().catch(()=>null);
      if(result?.success === false) throw new Error('服务器未确认会话删除');
      results.push(id);
    }
    return results;
  }, ids);
}
