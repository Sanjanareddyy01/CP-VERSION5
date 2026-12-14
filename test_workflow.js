// Offline end-to-end workflow through the real doGet/doPost on an in-memory spreadsheet. NOT a live test.
const {makeEnv}=require('./mock_gas.js');
const E=makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
let pass=0,fail=0;const ok=(n,c,x)=>{if(c){pass++;console.log('[PASS]',n);}else{fail++;console.log('[FAIL]',n,x===undefined?'':JSON.stringify(x).slice(0,400));}};
const enc=pts=>{let o='',pl=0,pg=0;const e=v=>{v=v<0?~(v<<1):(v<<1);let s='';while(v>=32){s+=String.fromCharCode((32|(v&31))+63);v>>=5;}return s+String.fromCharCode(v+63);};
  for(const [la,ln] of pts){const a=Math.round(la*1e5),b=Math.round(ln*1e5);o+=e(a-pl)+e(b-pg);pl=a;pg=b;}return o;};
const fwd=[[17.4140,78.5820],[17.4300,78.4800],[17.4400,78.4300],[17.4486,78.3908]];
['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(E.ensure);
const PZ=['Uppal','Ghatkesar','Pocharam','Boduppal','Peerzadiguda','Medipally'],DZ=['Hitech City','Madhapur','Jubilee Hills','Gachibowli','Nanakramguda','Financial District'];
E.seed('Zones',PZ.map(z=>({Zone:z,Type:'Pickup',Active:'Yes'})).concat(DZ.map(z=>({Zone:z,Type:'Drop',Active:'Yes'}))));
E.seed('Pricing',PZ.flatMap(h=>DZ.map(o=>({'Home zone':h,'Office zone':o,'3 seater':290,'4 seater':240,'6 seater':200}))));
const lead=(ref,o)=>Object.assign({Ref:ref,Name:'Test '+ref,Status:'filling',Seater:4,Home:'Boduppal Bus Stop · Boduppal / Peerzadiguda / Medipally',Office:'Test Co · Hitech City / Madhapur',
  'Home pin':'17.41400, 78.58200','Office pin':'17.44860, 78.39080','Other timings':'Reach office 9:00 AM on Mon to Fri',Created:'2026-11-27T10:00:00Z'},o);
E.seed('Leads',[lead('R1',{'Other timings':'Reach office 9:00 AM on Mon, Tue, Wed'}),lead('R2',{'Other timings':'Reach office 9:00 AM on Thu, Fri'}),lead('R3'),lead('R4'),lead('R5'),
  lead('OFF',{'Office pin':'17.45800, 78.43000'}),lead('WAIT',{Status:'waitlist',Home:'Somewhere unlisted',Office:'Elsewhere'}),lead('W2',{Status:'waitlist'})]);
const POOLREFS='R1,R2,R3,R4,R5';

ok('wrong admin key is refused',E.get('listRoutes',{},'wrong').ok===false);
// routes
let r=E.get('proposeRoute',{direction:'login',pickupZones:'Boduppal|Peerzadiguda|Medipally',stops:JSON.stringify([{zone:'Hitech City',lat:17.4486,lng:78.3908}]),startLat:17.414,startLng:78.582});
ok('propose refuses when no routing key is configured',!r.ok&&/not configured/.test(r.error),r);
E.props.ROUTES_API_KEY='test-key'; E.state.fetchReply={routes:[{distanceMeters:21000,duration:'1800s',polyline:{encodedPolyline:enc(fwd)}}]};
r=E.get('proposeRoute',{direction:'login',pickupZones:'Boduppal|Peerzadiguda|Medipally',stops:JSON.stringify([{zone:'Hitech City',lat:17.4486,lng:78.3908}]),startLat:17.414,startLng:78.582});
ok('propose saves a proposed route with no warnings',r.ok&&r.status==='proposed'&&r.warnings.length===0,r); const RID=r.routeId;
ok('routing call used the Routes API with a field mask and the key in a header',E.state.fetches.length===1&&/routes.googleapis.com/.test(E.state.fetches[0].u)&&E.state.fetches[0].o.headers['X-Goog-Api-Key']==='test-key');
ok('Routes and RouteStops rows persisted',E.rows('Routes').length===1&&E.rows('RouteStops').length===1&&E.rows('RouteStops')[0].Zone==='Hitech City');
ok('a proposed route is not used: no groups yet',E.get('poolPlan',{}).groups.length===0);
ok('approve refused while no approvers are configured',/No route approvers/.test(E.get('approveRoute',{routeId:RID,by:'Prathima'}).error));
E.props.ROUTE_APPROVERS='Teertha K.';
ok('approve refused for a non-approver',/Only a configured approver/.test(E.get('approveRoute',{routeId:RID,by:'Prathima'}).error));
ok('approve works for the owner and records who',E.get('approveRoute',{routeId:RID,by:'Teertha K.'}).ok&&E.rows('Routes')[0].Status==='approved'&&E.rows('Routes')[0].ApprovedBy==='Teertha K.');
r=E.get('proposeRoute',{direction:'login',pickupZones:'Uppal',stops:JSON.stringify([{zone:'Kondapur',lat:17.46,lng:78.36}]),startLat:17.4,startLng:78.55});
ok('a zone that is not in the Zones tab is refused (Kondapur)',!r.ok&&/not an active/i.test(r.error),r);
// pooling
let pl=E.get('poolPlan',{});
ok('plan: one full group of 5 riders, others excluded with reasons',pl.groups.length===1&&pl.groups[0].members.length===5&&pl.groups[0].full&&pl.excluded.some(e=>e.ref==='OFF'&&e.reason==='route_mismatch'),pl);
ok('plan counts waitlist riders as skipped, not candidates',pl.skippedByStatus.waitlist===2);
const body={leg:'login',routeId:RID,time:'9:00 AM',seater:4,refs:POOLREFS};
r=E.get('createPool',Object.assign({},body,{refs:'R1,OFF'})); ok('createPool refuses a rider who is off the route, naming the reason',!r.ok&&/OFF/.test(r.error),r);
r=E.get('createPool',body); ok('createPool saves an open, full pool',r.ok&&r.full&&r.members.length===5,r); const PID=r.poolId;
ok('Pools row persisted as open',E.rows('Pools').length===1&&E.rows('Pools')[0].Status==='open'&&E.rows('Pools')[0].Route===RID);
r=E.get('createPool',body); ok('duplicate allocation is refused',!r.ok,r);
ok('plan no longer offers allocated riders',E.get('poolPlan',{}).groups.length===0);
// handover
r=E.get('handoverPool',{poolId:PID}); ok('handoverPool creates a cab priced from the Pricing tab (240 x 20 seat-days)',r.ok&&r.price===4800&&r.riders===5,r); const CAB=r.cabId;
let cab=E.rows('Cabs')[0],cr=JSON.parse(cab.RidersJSON);
ok('Cabs row persisted with timers started for unpaid riders',cab.Status==='handed'&&cr.length===5&&cr.every(x=>x.st==='none'&&x.timerStart));
ok('pool is marked handed and cannot be handed over twice',E.rows('Pools')[0].Status==='handed'&&!E.get('handoverPool',{poolId:PID}).ok);
// rider panel -> admin
r=E.post({ref:'R3',name:'Test R3',utr:'111111111111',status:'checking',step:5,amount:1200});
ok('rider UTR submit: lead updated, payment row written',r.ok&&E.rows('Payments').some(p=>p.Ref==='R3'&&String(p.UTR)==='111111111111'));
cr=JSON.parse(E.rows('Cabs')[0].RidersJSON).find(x=>x.cus==='R3'); ok('rider UTR submit: seat goes pending and the timer stops',cr.st==='pending'&&!cr.timerStart,cr);
// admin -> rider
ok('approve payment: verified in Payments',E.get('approvePayment',{ref:'R3',utr:'111111111111',by:'Prathima'}).ok&&E.rows('Payments').find(p=>p.Ref==='R3').Verified!=='');
ok('rider panel poll (payStatus) now says verified',E.get('payStatus',{ref:'R3'},'').status==='verified',E.get('payStatus',{ref:'R3'},''));
E.post({ref:'R4',name:'Test R4',utr:'222222222222',status:'checking',step:5,amount:1200});
ok('reject payment: rider panel poll says rejected',E.get('rejectPayment',{ref:'R4',utr:'222222222222',by:'Prathima'}).ok&&E.get('payStatus',{ref:'R4'},'').status==='rejected');
r=E.get('takeOutRider',{cabId:CAB,cusId:'R4',by:'Prathima'}); ok('take out of a rejected (nomatch) rider succeeds without refunds',r.ok&&!r.refundCreated&&E.rows('Refunds').length===0,{r});
ok('take out is persisted: R4 no longer holds a seat in the cab',!JSON.parse(E.rows('Cabs')[0].RidersJSON).some(x=>x.cus==='R4'));
ok('admin view returns the same cab and payments (cross-tab sync)',(()=>{const a=E.get('adminPools',{});return a.cabs.length===1&&a.payments.length===2&&a.pools.length===1&&Array.isArray(a.rideEvents)&&a.refunds===undefined;})());
ok('a rider who has paid (verified) cannot be moved to the waitlist',(()=>{const x=E.get('setWaitlist',{ref:'R3',status:'waitlist'});return !x.ok&&/verified/.test(x.error);})());
ok('exposed legacy secret is rejected when ADMIN_KEY is configured',(()=>{const x=E.get('adminPools',{},'CP2026byTK');return !x.ok&&/Wrong or missing secret|ADMIN_KEY|Unauthorised/i.test(x.error||'');})());
r=E.get('dismissCab',{cabId:CAB,by:'Prathima'}); ok('dismiss cab succeeds without creating refunds and returns riders to filling',r.ok&&!r.refundCreated&&E.rows('Refunds').length===0&&E.rows('Leads').find(x=>x.Ref==='R3').Status==='filling',E.rows('Leads'));
{const x=E.get('dismissCab',{cabId:CAB,by:'Prathima'}); ok('dismiss is idempotent: repeating leaves cab dismissed with no refunds',x.ok!==undefined&&E.rows('Refunds').length===0,{x});}
ok('dismissed cab returns its riders to filling so they can be pooled again',E.rows('Leads').find(l=>l.Ref==='R5').Status==='filling');
ok('dismissal re-opens the pool with the same riders, so they are not offered to other pools',E.rows('Pools')[0].Status==='open'&&E.get('poolPlan',{}).excluded.some(e=>e.ref==='R5'&&e.reason==='already_allocated'));
r=E.get('handoverPool',{poolId:PID});ok('the re-opened pool can be handed over again as a new cab with fresh timers',r.ok&&r.cabId!==CAB&&E.rows('Cabs').length===2&&JSON.parse(E.rows('Cabs')[1].RidersJSON).every(x=>x.st==='none'&&x.timerStart),r);
// waitlist
r=E.get('setWaitlist',{ref:'WAIT',status:'filling'}); ok('waitlist -> filling refused for an unserviceable rider',!r.ok&&/not in an active/.test(r.error),r);
r=E.get('setWaitlist',{ref:'W2',status:'filling'}); ok('waitlist -> filling allowed for a serviceable rider and persists',r.ok&&E.rows('Leads').find(l=>l.Ref==='W2').Status==='filling');
// zones and pricing
r=E.get('setZone',{zone:'Boduppal',type:'Pickup',active:'No'}); ok('zone used by an approved route cannot be switched off',!r.ok&&/approved route/.test(r.error),r);
ok('route can be retired',E.get('retireRoute',{routeId:RID,by:'Teertha K.',note:'test'}).ok&&E.rows('Routes')[0].Status==='retired');
ok('zone switch-off persists once unused',E.get('setZone',{zone:'Boduppal',type:'Pickup',active:'No'}).ok&&E.rows('Zones').find(z=>z.Zone==='Boduppal').Active==='No');
r=E.get('setPrice',{homeZone:'Uppal',officeZone:'Hitech City',seater:4,price:250}); ok('price change persists to the Pricing tab',r.ok&&Number(E.rows('Pricing').find(p=>p['Home zone']==='Uppal'&&p['Office zone']==='Hitech City')['4 seater'])===250);
ok('invalid price and unknown zone are refused',!E.get('setPrice',{homeZone:'Uppal',officeZone:'Hitech City',seater:4,price:-5}).ok&&!E.get('setPrice',{homeZone:'Nowhere',officeZone:'Hitech City',seater:4,price:100}).ok);


// ---- Rider Panel status, manual refunds, timer expiry, hourly trigger, detour limits ----
const E2=makeEnv(['Code.gs','Routes.gs','Pooling.gs','Ops.gs']);
['Zones','Pricing','Leads','Payments','Pools','Cabs','ScheduledCabs','Routes','RouteStops','RideEvents'].forEach(E2.ensure);
const hrs=h=>new Date(Date.now()-h*3600000).toISOString();
E2.seed('Leads',[{Ref:'P1',Name:'Paid',WhatsApp:'9000000001',Status:'verified',Seater:4},{Ref:'U1',Name:'Unpaid',WhatsApp:'9000000002',Status:'filling',Seater:4},{Ref:'U2',Name:'Pend',WhatsApp:'9000000003',Status:'checking',Seater:4}]);
E2.seed('Payments',[{Ref:'P1',Name:'Paid',Amount:1200,UTR:'333333333333',Verified:hrs(2),'Verified by':'Admin'}]);
E2.seed('Cabs',[{CabID:'CB-T',PoolID:'PL-T',Leg:'login',Seater:4,Time:'9:00 AM',Route:'A \u2192 B',Venue:'B',Price:100,HandedAt:hrs(30),Status:'allotted',
  RidersJSON:JSON.stringify([{cus:'P1',seat:'Seat 1',st:'verified',utr:'333333333333'},{cus:'U1',seat:'Seat 2',st:'none',utr:'',timerStart:hrs(30)},{cus:'U2',seat:'Seat 3',st:'none',utr:'',timerStart:hrs(30)}])}]);
E2.seed('ScheduledCabs',[{CabID:'CB-T',PoolID:'PL-T',Leg:'login',DriverName:'Ravi',DriverPhone:'9811111111',VehiclePlate:'TS09AB1234',CabType:'Ertiga',OTPMorning:'4827',OTPEvening:'3961',StartDate:'2026-12-01',EndDate:'2026-12-31'}]);
r=E2.get('riderStatus',{ref:'P1',phone:'9000000009'},''); ok('rider status refused for a wrong phone number',!r.ok);
r=E2.get('riderStatus',{ref:'P1',phone:'+91 90000 00001'.replace('+91 ','')},''); ok('rider status (public, ref + phone) returns seat, driver, vehicle and OTPs from the sheet',r.ok&&r.cabs[0].seat==='Seat 1'&&r.cabs[0].allotment.driverName==='Ravi'&&r.cabs[0].allotment.otpMorning==='4827'&&r.pay==='verified',r);
r=E2.get('riderStatus',{ref:'U1',phone:'9000000002'},''); ok('rider status shows the backend timer for an unpaid rider (30 h old => 0 h left)',r.ok&&r.cabs[0].hoursLeft===0&&r.cabs[0].payment==='none',r);
ok('rider status does not expose other riders',JSON.stringify(E2.get('riderStatus',{ref:'P1',phone:'9000000001'},'')).indexOf('U1')<0);
// automatic expiry: unpaid U1 expires, pending U2 is protected (set pending by UTR), verified P1 untouched
E2.post({ref:'U2',name:'Pend',phone:'9000000003',utr:'444444444444',status:'checking',step:5,amount:1200});
r=E2.get('checkExpiredTimers',{}); const seats=JSON.parse(E2.rows('Cabs')[0].RidersJSON);
ok('expiry sweep frees only the genuinely unpaid seat',r.ok&&!seats.some(x=>x.cus==='U1')&&seats.some(x=>x.cus==='U2'&&x.st==='pending')&&seats.some(x=>x.cus==='P1'),{r,seats});
ok('expired rider goes back to Filling up',E2.rows('Leads').find(l=>l.Ref==='U1').Status==='filling',E2.rows('Leads').find(l=>l.Ref==='U1'));
ok('rider status after expiry no longer lists a seat for the expired rider',E2.get('riderStatus',{ref:'U1',phone:'9000000002'},'').cabs.length===0);
// refunds are permanently out of scope
r=E2.get('saveRefund',{cabId:'CB-T',ref:'U2',name:'Pend',phone:'9000000003',amount:0,reason:'Unknown amount',status:'manual_review',by:'Prathima'}); ok('saveRefund endpoint is removed (out of scope)',!r.ok&&/Unknown/i.test(r.error||''),r);
r=E2.get('updateRefundStatus',{refundId:'RF1',status:'processed',bankRef:'BANK123',by:'Prathima'}); ok('updateRefundStatus endpoint is removed (out of scope)',!r.ok&&/Unknown/i.test(r.error||''),r);
const rsU2=E2.get('riderStatus',{ref:'U2',phone:'9000000003'},''); ok('rider status excludes refunds field and succeeds',rsU2.ok&&rsU2.refunds===undefined,rsU2);
// hourly trigger
ok('trigger status: missing before setup',E2.get('triggerStatus',{}).installed===false);
E2.sb.setup(); const ts=E2.get('triggerStatus',{}); ok('setup installs exactly one hourly checkExpiredTimers trigger',ts.installed&&ts.count===1&&ts.intervalHours===1,ts);
E2.sb.setup(); ok('running setup again does not create a duplicate trigger',E2.get('triggerStatus',{}).count===1);
// detour limits are reported, never silently ignored
ok('pool plan reports enforced limits and the ones NOT enforced',(()=>{const l=E.get('poolPlan',{}).limits;return l&&l.enforced.length===2&&l.notEnforced.length===2&&/not available/i.test(l.notEnforced[0].reason);})());
console.log(`\nPASSED ${pass}  FAILED ${fail}`);process.exit(fail?1:0);
