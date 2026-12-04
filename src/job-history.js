const labels={queued:'等待执行',running:'执行中',succeeded:'成功',failed:'失败',interrupted:'已中断',cancelled:'已取消'};
function time(value){const d=new Date(value);return value&&Number.isFinite(d.getTime())?d.toLocaleString('zh-CN',{hour12:false}):'未记录';}
function snapshot(j){return {startedAt:j.startedAt,completedAt:j.completedAt,status:j.status,error:j.error,technicalError:j.technicalError};}
function begin(j,now=new Date().toISOString()){j.attempts ||= [];if(j.startedAt&&!j.attempts.some(a=>a.startedAt===j.startedAt))j.attempts.push(snapshot(j));j.status='running';j.startedAt=now;delete j.completedAt;delete j.error;delete j.technicalError;}
function finish(j,now=new Date().toISOString()){j.completedAt=now;j.attempts ||= [];j.attempts.push(snapshot(j));}
function lines(j){const end={succeeded:'成功时间',failed:'失败时间',interrupted:'中断记录时间',cancelled:'取消时间'}[j.status];return ['开始执行：'+time(j.startedAt),...(end?[end+'：'+time(j.completedAt)]:[])];}
module.exports={labels,time,begin,finish,lines};
