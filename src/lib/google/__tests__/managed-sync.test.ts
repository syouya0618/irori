import { describe, expect, it, vi } from "vitest"
import { syncManaged } from "../managed-sync"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/types/database"
import { exportDescription } from "@/lib/domain/google-calendar-export"

const target = {calendar_id:"dedicated",household_id:"h",user_id:"u",marker:"owner",google_account_id:"subject",page_token:null,sync_token:"sync1",window_start:"2026-11-01",window_end:"2027-11-01",scanned_on:"2099-01-01"}
function fixture(incoming: {remote_id:string;cancelled:boolean;queued_at:string}[]=[], context:(id:string)=>object=()=>({})) {
  const ack=vi.fn()
  const retry=vi.fn()
  const rpc=vi.fn().mockResolvedValue({data:null,error:null})
  const finish = (data: unknown) => {
    const result = {data, count:0,error:null}
    const chain = {eq:()=>chain,order:()=>chain,limit:()=>result,throwOnError:()=>result,then:(resolve: (value: typeof result)=>unknown)=>resolve(result)}
    return chain
  }
  const db = {rpc:(name:string,args:{p_remote?:string})=>name==="google_managed_series_context" ? Promise.resolve({data:context(args.p_remote ?? ""),error:null}) : rpc(name,args), from:(table:string)=>({select:()=>finish(table==="google_managed_inbox"?incoming:[]),delete:()=>{ack(); return finish(null)},update:()=>{retry();return finish(null)}})}
  const api=vi.fn().mockResolvedValueOnce(Response.json({id:"dedicated",description:exportDescription("owner")}))
  return {rpc,api,ack,retry,db:db as unknown as SupabaseClient<Database>}
}
describe("managed sync worker",()=>{
  it("commits IDs with the next page token and keeps the same incremental query",async()=>{
    const {db,api,rpc}=fixture()
    api.mockResolvedValueOnce(Response.json({items:[{id:"g",status:"cancelled"}],nextPageToken:"page2"}))
    expect(await syncManaged(db,{...target,page_token:"page1"},"lease",api,async()=>{})).toBe(false)
    const query=new URL(api.mock.calls[1][0],"https://example.test").searchParams
    expect(query.get("syncToken")).toBe("sync1")
    expect(query.get("pageToken")).toBe("page1")
    expect(query.has("timeMin")).toBe(false)
    expect(rpc).toHaveBeenCalledWith("google_managed_cursor",expect.objectContaining({p_items:[{id:"g",cancelled:true}],p_sync:"sync1",p_page:"page2"}))
  })
  it("resets only the cursor on 410 and commits nothing on malformed input",async()=>{
    const expired=fixture()
    expired.api.mockResolvedValueOnce(new Response(null,{status:410}))
    expect(await syncManaged(expired.db,target,"lease",expired.api,async()=>{})).toBe(false)
    expect(expired.rpc.mock.calls).toHaveLength(1)
    expect(expired.rpc.mock.calls[0][1]).toMatchObject({p_sync:null,p_page:null,p_items:[]})
    const bad=fixture()
    bad.api.mockResolvedValueOnce(Response.json({items:[{}],nextSyncToken:"s2"}))
    await expect(syncManaged(bad.db,target,"lease",bad.api,async()=>{})).rejects.toThrow()
    expect(bad.rpc).not.toHaveBeenCalled()
  })
  it("conditionally patches an exact event and acknowledges the returned version",async()=>{
    const {db,api,rpc}=fixture([{remote_id:"g",cancelled:false,queued_at:"v"}])
    const wire={id:"g",etag:"v1",summary:"old",start:{date:"2026-11-26"},end:{date:"2026-11-27"}}
    api.mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"})).mockResolvedValueOnce(Response.json(wire))
      .mockResolvedValueOnce(Response.json({...wire,etag:"v2",summary:"new"}))
    rpc.mockResolvedValueOnce({error:null}).mockResolvedValueOnce({data:{action:"patch",doc:{title:"new",timing:{start:"2026-11-26",end:"2026-11-26"}}},error:null})
      .mockResolvedValueOnce({data:{action:"none"},error:null})
    expect(await syncManaged(db,target,"lease",api,async()=>{})).toBe(true)
    expect(api.mock.calls[3][1]).toMatchObject({method:"PATCH",headers:{"If-Match":"v1"}})
    expect(rpc.mock.calls[2][1]).toMatchObject({p_etag:"v2",p_doc:{title:"new"}})
  })
  it("on 412 neither retries nor records the version as its own write, and the next pass hands the newer Google version to the exchange",async()=>{
    // A spouse edited the event in Google after this pass read it. The write is a
    // compare-and-swap on the version read, so Google refuses it (412).
    const wire={id:"g",etag:"v1",summary:"old",start:{date:"2026-11-26"},end:{date:"2026-11-27"}}
    const writes=(f: ReturnType<typeof fixture>)=>f.api.mock.calls.filter(call=>call[1]?.method && call[1].method!=="GET")
    const exchanged=(f: ReturnType<typeof fixture>)=>f.rpc.mock.calls.filter(call=>call[0]==="google_managed_exchange").map(call=>[call[1].p_etag,call[1].p_doc?.title])
    const first=fixture([{remote_id:"g",cancelled:false,queued_at:"q1"}])
    first.api.mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"})).mockResolvedValueOnce(Response.json(wire))
      .mockResolvedValueOnce(new Response(null,{status:412}))
    first.rpc.mockResolvedValueOnce({error:null}).mockResolvedValueOnce({data:{action:"patch",doc:{title:"irori",timing:{start:"2026-11-26",end:"2026-11-26"}}},error:null})
    await syncManaged(first.db,target,"lease",first.api,async()=>{})
    expect(writes(first)).toHaveLength(1)
    expect(writes(first)[0][1]).toMatchObject({method:"PATCH",headers:{"If-Match":"v1"}})
    // No second exchange: a version irori did not write is never recorded as its own.
    // The DB keeps the job pending with its intent (20261126110001), so it returns next pass.
    expect(exchanged(first)).toEqual([["v1","old"]])

    const spouse={...wire,etag:"v2",summary:"spouse"}
    const second=fixture([{remote_id:"g",cancelled:false,queued_at:"q2"}])
    second.api.mockResolvedValueOnce(Response.json({items:[{id:"g",etag:"v2"}],nextSyncToken:"s3"})).mockResolvedValueOnce(Response.json(spouse))
    second.rpc.mockResolvedValueOnce({error:null}).mockResolvedValueOnce({data:{action:"conflict"},error:null})
    await syncManaged(second.db,target,"lease",second.api,async()=>{})
    // The next pass reads the spouse's version and lets the three-way merge decide; it does not resend under the new ETag.
    expect(exchanged(second)).toEqual([["v2","spouse"]])
    expect(writes(second)).toEqual([])
  })
  it("retains a cancelled occurrence in the durable inbox until its parent decision",async()=>{
    const {db,api,rpc,ack,retry}=fixture([{remote_id:"child",cancelled:true,queued_at:"queued"}],id=>
      id==="child" ? {kind:"instance",master:"parent",bound:true,anchor:"2026-11-26"} : {kind:"master",series:"series",active:false})
    api.mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"}))
      .mockResolvedValueOnce(new Response(null,{status:410}))
      .mockResolvedValueOnce(Response.json({id:"parent",etag:"removed",status:"cancelled"}))
    rpc.mockResolvedValueOnce({error:null}).mockResolvedValueOnce({data:{action:"conflict"},error:null})
    await syncManaged(db,target,"lease",api,async()=>{})
    expect(ack).not.toHaveBeenCalled()
    expect(retry).toHaveBeenCalled()
    expect(rpc.mock.calls.filter(x=>x[0]==="google_managed_exchange").map(x=>x[1].p_remote)).toEqual(["parent"])
  })
  it("inserts a recurring master using the durable ID and its time zone",async()=>{
    const {db,api,rpc}=fixture([{remote_id:"s123",cancelled:false,queued_at:"queued"}],()=>({kind:"master",series:"series"}))
    const rule={lines:["RRULE:FREQ=WEEKLY;COUNT=3"],startZone:"Asia/Tokyo",endZone:"Asia/Tokyo"}
    const doc={title:"通院以外の予定",timing:{startAt:"2026-11-26T02:00:00.000Z",endAt:"2026-11-26T03:00:00.000Z"},rule}
    api.mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"}))
      .mockResolvedValueOnce(new Response(null,{status:404}))
      .mockResolvedValueOnce(Response.json({id:"s123",etag:"v1",summary:doc.title,recurrence:rule.lines,start:{dateTime:doc.timing.startAt,timeZone:rule.startZone},end:{dateTime:doc.timing.endAt,timeZone:rule.endZone}}))
    rpc.mockResolvedValueOnce({error:null}).mockResolvedValueOnce({data:{action:"insert",doc},error:null}).mockResolvedValueOnce({data:{action:"none"},error:null})
    await syncManaged(db,target,"lease",api,async()=>{})
    expect(api.mock.calls[3][1].method).toBe("POST")
    expect(JSON.parse(api.mock.calls[3][1].body)).toMatchObject({id:"s123",recurrence:rule.lines,start:{timeZone:"Asia/Tokyo"}})
    expect(rpc.mock.calls[2][1]).toMatchObject({p_master:true,p_etag:"v1",p_doc:doc})
  })
})

describe("retired series in the worker",()=>{
  const master={id:"gmaster",etag:"v9",summary:"習い事",recurrence:["RRULE:FREQ=WEEKLY;UNTIL=20271202T145959Z"],
    start:{dateTime:"2026-11-02T01:00:00.000Z",timeZone:"Asia/Tokyo"},end:{dateTime:"2026-11-02T02:00:00.000Z",timeZone:"Asia/Tokyo"}}
  const exchanges=(rpc: ReturnType<typeof fixture>["rpc"])=>rpc.mock.calls.filter(call=>call[0]==="google_managed_exchange")
  const run=async(context:(id:string)=>object, incoming={remote_id:"gmaster",cancelled:false,queued_at:"q"}, get:object=master)=>{
    const f=fixture([incoming],context)
    f.api.mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"})).mockResolvedValue(Response.json(get))
    await syncManaged(f.db,target,"lease",f.api,async()=>{}).catch(()=>undefined)
    return f
  }
  it("leaves a master stopped at the same version alone, but exchanges any other version",async()=>{
    const same=await run(()=>({kind:"master",series:"s",retired:true,active:false,stoppedEtag:"v9"}))
    expect(exchanges(same.rpc)).toEqual([])
    expect(same.ack).toHaveBeenCalled()
    const other=await run(()=>({kind:"master",series:"s",retired:true,active:false,stoppedEtag:"v8"}))
    expect(exchanges(other.rpc)).toHaveLength(1)
  })
  it("sends an end date the owner set in Google to the exchange, even while a stop plan exists",async()=>{
    const plan={etag:"v1",lines:null,cut:"2027-12-02T15:00:00.000Z",allDay:false,knownCancelled:[]}
    const ended=await run(()=>({kind:"master",series:"s",retired:true,active:false,stoppedEtag:null,stopPlan:plan}))
    expect(exchanges(ended.rpc)).toHaveLength(1)
  })
  it("leaves irori's own trim of a retiring master to the stop, but sends any other recurrence to the exchange",async()=>{
    const plan={etag:"v1",masterEtag:"v5",lines:[...master.recurrence],before:{title:"習い事"},cut:"2027-12-02T15:00:00.000Z",allDay:false,knownCancelled:[]}
    const own=await run(()=>({kind:"master",series:"s",retired:true,active:false,stoppedEtag:null,stopPlan:plan}))
    expect(exchanges(own.rpc)).toEqual([])
    expect(own.ack).toHaveBeenCalled()
    const other=await run(()=>({kind:"master",series:"s",retired:true,active:false,stoppedEtag:null,stopPlan:{...plan,lines:["RRULE:FREQ=WEEKLY;UNTIL=20280101T000000Z"]}}))
    expect(exchanges(other.rpc)).toHaveLength(1)
    const live=await run(()=>({kind:"master",series:"s",retired:false,active:true,stoppedEtag:null,stopPlan:plan}))
    expect(exchanges(live.rpc)).toHaveLength(1)
  })
  it("drops a cancellation irori never knew in a retired series, but not in a live one",async()=>{
    const child={id:"gmaster_20280103T010000Z",etag:"c1",status:"cancelled",recurringEventId:"gmaster",originalStartTime:{dateTime:"2028-01-03T01:00:00.000Z"}}
    const responses=(f: ReturnType<typeof fixture>)=>f.api.mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"}))
      .mockResolvedValueOnce(Response.json(child)).mockResolvedValueOnce(Response.json(master))
    const retired=fixture([{remote_id:child.id,cancelled:true,queued_at:"q"}],id=>id==="gmaster" ? {kind:"master",series:"s",retired:true,active:false,stoppedEtag:"v9"} : {})
    responses(retired)
    await syncManaged(retired.db,target,"lease",retired.api,async()=>{})
    expect(exchanges(retired.rpc)).toEqual([])
    expect(retired.ack).toHaveBeenCalled()
    const active=fixture([{remote_id:child.id,cancelled:true,queued_at:"q"}],id=>id==="gmaster" ? {kind:"master",series:"s",retired:false,active:true} : {})
    active.rpc.mockResolvedValue({data:{action:"none"},error:null})
    responses(active)
    await syncManaged(active.db,target,"lease",active.api,async()=>{}).catch(()=>undefined)
    expect(exchanges(active.rpc).map(call=>call[1].p_remote)).toContain(child.id)
  })
  it("sends a never-observed live occurrence of a retired series to the exchange (where it becomes an owner decision)",async()=>{
    // The premise of cancelling ahead of the window: the same occurrence left live
    // reaches the exchange, while the cancelled one above is dropped before it.
    const live={id:"gmaster_20280103T010000Z",etag:"c2",status:"confirmed",summary:"習い事",recurringEventId:"gmaster",
      originalStartTime:{dateTime:"2028-01-03T01:00:00.000Z"},start:{dateTime:"2028-01-03T01:00:00.000Z"},end:{dateTime:"2028-01-03T02:00:00.000Z"}}
    const f=fixture([{remote_id:live.id,cancelled:false,queued_at:"q"}],id=>id==="gmaster" ? {kind:"master",series:"s",retired:true,active:false,stoppedEtag:"v9"} : {})
    f.rpc.mockResolvedValue({data:{action:"conflict"},error:null})
    f.api.mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"})).mockResolvedValueOnce(Response.json(live)).mockResolvedValueOnce(Response.json(master))
    await syncManaged(f.db,target,"lease",f.api,async()=>{}).catch(()=>undefined)
    expect(exchanges(f.rpc).map(call=>[call[1].p_remote,call[1].p_state])).toEqual([[live.id,"present"]])
  })
  it("visits retiring series least recently visited first, so a fourth series is not starved",async()=>{
    const orders:unknown[][]=[]
    const rpc=vi.fn().mockResolvedValue({data:{ready:false,reason:"children_unsettled"},error:null})
    const from=(table:string)=>{
      const eqs:Record<string,unknown>={}
      let head=false
      const result=()=>head ? {data:null,error:null,count:table==="google_managed_events" && eqs.retired_master ? 4 : 0}
        : {data:table==="google_managed_events" && eqs.retired_master ? [{remote_id:"a"},{remote_id:"b"},{remote_id:"c"}] : [],error:null,count:null}
      const chain={eq:(k:string,v:unknown)=>{eqs[k]=v;return chain},order:(...args:unknown[])=>{if (eqs.retired_master) orders.push(args);return chain},limit:()=>result(),
        then:(resolve:(value:unknown)=>unknown)=>resolve(result())}
      return {select:(_:string,opts?:{head?:boolean})=>{head=Boolean(opts?.head);return chain}}
    }
    const api=vi.fn().mockResolvedValueOnce(Response.json({id:"dedicated",description:exportDescription("owner")}))
      .mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"}))
    await syncManaged({rpc,from} as unknown as SupabaseClient<Database>,target,"lease",api,async()=>{})
    expect(orders[0]).toEqual(["stop_visited_at",{ascending:true,nullsFirst:true}])
    expect(rpc.mock.calls.filter(call=>call[0]==="google_managed_stop_plan").map(call=>call[1].p_remote)).toEqual(["a","b","c"])
  })
  it("starts the stop only after the queue drained",async()=>{
    const runWith=async(outstanding: number)=>{
      const rpc=vi.fn().mockResolvedValue({data:{ready:false,reason:"children_unsettled"},error:null})
      const from=(table:string)=>{
        const eqs:Record<string,unknown>={}
        let head=false
        const result=()=>{
          if (head) return {data:null,error:null,count:table!=="google_managed_events" ? 0 : eqs.retired_master ? 1 : outstanding}
          return {data:table==="google_managed_events" && eqs.retired_master ? [{remote_id:"gmaster"}] : [],error:null,count:null}
        }
        const chain={eq:(k:string,v:unknown)=>{eqs[k]=v;return chain},order:()=>chain,limit:()=>result(),
          then:(resolve:(value:unknown)=>unknown)=>resolve(result())}
        return {select:(_:string,opts?:{head?:boolean})=>{head=Boolean(opts?.head);return chain}}
      }
      const api=vi.fn().mockResolvedValueOnce(Response.json({id:"dedicated",description:exportDescription("owner")}))
        .mockResolvedValueOnce(Response.json({items:[],nextSyncToken:"s2"}))
      const db={rpc,from} as unknown as SupabaseClient<Database>
      expect(await syncManaged(db,target,"lease",api,async()=>{})).toBe(false)
      return rpc.mock.calls.filter(call=>call[0]==="google_managed_stop_plan").map(call=>call[1].p_remote)
    }
    expect(await runWith(0)).toEqual(["gmaster"])
    expect(await runWith(1)).toEqual([])
  })
})
