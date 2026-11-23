import {inspectStorage, storageFaulted, type Environment} from './storage.js';

const known = ['/session','/login','/logout','/platform','/platform/metrics','/investigations','/investigations/:id','/investigations/:id/save',
  '/alerts','/incidents','/incidents/simulate','/incidents/:id','/incidents/:id/investigate','/incidents/:id/responses','/responses/:id','/responses/:id/approve','/responses/:id/execute','/responses/:id/rollback','/responses/:id/report',
  '/ai-workloads','/ai-workloads/runs','/ai-workloads/runs/:id','/ai-workloads/evaluations','/ai-workloads/evaluations/:id','/ai-workloads/capture'];
export function routeLabel(path: string){const normalized=path.replace(/^\/api\/ops/,'').replace(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/g,':id');return known.includes(normalized)?normalized:'other';}
interface Sample{at:number;durationMs:number;status:number;route:string}
export class Platform {
  readonly startedAt=new Date().toISOString();draining=false;active=0;
  private counters=new Map<string,number>();private samples:Sample[]=[];private aborted=0;
  private storage?:Awaited<ReturnType<typeof inspectStorage>>;private checkedAt=0;private checking?:Promise<Awaited<ReturnType<typeof inspectStorage>>>;
  constructor(private directory:string,readonly environment:Environment,readonly releaseId:string,readonly maximumInflight=16,private minimumFreeBytes=16777216){}
  admit(){if(this.active>=this.maximumInflight)return false;this.active++;return true;}
  leave(){this.active=Math.max(0,this.active-1);}
  record(path:string,method:string,status:number,durationMs:number,aborted=false){
    const route=routeLabel(path);const verb=['GET','POST','HEAD','OPTIONS'].includes(method)?method:'OTHER';
    if(aborted){this.aborted++;return;}
    const key=JSON.stringify({route,method:verb,status_class:`${Math.floor(status/100)}xx`});this.counters.set(key,(this.counters.get(key)??0)+1);
    if(!['/session','/login','/logout','/platform','/platform/metrics','other'].includes(route)){
      this.samples.push({at:Date.now(),durationMs,status,route});this.samples=this.samples.filter(item=>item.at>=Date.now()-900000).slice(-10000);
    }
  }
  async readiness(force=false){
    if(storageFaulted())return {status:'unavailable' as const,files:0,bytes:0,freeBytes:null};
    if(!force&&this.storage&&Date.now()-this.checkedAt<2000)return this.storage;
    if(!this.checking)this.checking=inspectStorage(this.directory,this.environment,this.minimumFreeBytes).then(value=>{this.storage=value;this.checkedAt=Date.now();return value;}).finally(()=>{this.checking=undefined;});
    return this.checking;
  }
  async report(){
    const storage=await this.readiness();const eligible=this.samples.filter(item=>item.at>=Date.now()-900000&&(item.status<400||item.status>=500));
    const failed=eligible.filter(item=>item.status>=500).length;const observed=eligible.length?(eligible.length-failed)/eligible.length:null;
    const fast=eligible.filter(item=>!['/investigations','/incidents/simulate','/responses/:id/execute','/incidents/:id/investigate'].includes(item.route));
    const durations=fast.map(item=>item.durationMs).sort((a,b)=>a-b);const p95=durations.length?durations[Math.ceil(durations.length*.95)-1]:null;
    return {environment:this.environment,scope:'local single-operator process',releaseId:this.releaseId,startedAt:this.startedAt,uptimeSeconds:Math.floor(process.uptime()),draining:this.draining,
      ready:!this.draining&&storage.status==='ready',storage,activeRequests:this.active,limits:{maximumInflight:this.maximumInflight,investigationsPerMinute:5,concurrentInvestigations:1,responseDeadlineMs:1000,sourceResponseBytes:1048576,bodyBytes:8192},
      sli:{windowMinutes:15,minimumSamples:100,eligibleRequests:eligible.length,serverErrors:failed,availability:observed,availabilityTarget:.995,availabilityStatus:eligible.length<100?'insufficient-data':observed!>=.995?'within-target':'breached',
        controlRequests:fast.length,controlP95Ms:p95,controlP95TargetMs:500,latencyStatus:fast.length<100?'insufficient-data':p95!<=500?'within-target':'breached'},
      process:{rssBytes:process.memoryUsage().rss,heapUsedBytes:process.memoryUsage().heapUsed},abortedRequests:this.aborted,
      limitations:['Process-local measurements reset on restart; the rolling sample is capped at 10,000.','Availability excludes caller 4xx and health/session/metrics traffic. Latency excludes long investigation/response workflows.','Targets are local engineering objectives, not verified production SLOs. No hard dollar cap or live provider cost is claimed.','Live AWS, multi-user identity, cross-account/Region operation, external monitoring, and production recovery remain unvalidated.']};
  }
  metrics(){
    const lines=['# TYPE ops_http_requests_total counter'];
    for(const [key,value]of this.counters){const labels=JSON.parse(key);lines.push(`ops_http_requests_total{route="${labels.route}",method="${labels.method}",status_class="${labels.status_class}"} ${value}`);}
    lines.push('# TYPE ops_http_aborted_total counter',`ops_http_aborted_total ${this.aborted}`,'# TYPE ops_http_active gauge',`ops_http_active ${this.active}`,'# TYPE ops_process_uptime_seconds gauge',`ops_process_uptime_seconds ${Math.floor(process.uptime())}`);
    return lines.join('\n')+'\n';
  }
}
