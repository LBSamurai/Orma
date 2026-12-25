// Display names and examples only. Keep command IDs, constraints and native
// confirmations in the original catalog. The menu can also search those names.
const names={
 balance:'Keep balance',rise:'Rise from sitting',recover:'Get up from ground',damp:'Release motors',
 avoid:'Enable avoidance',speed:'Check speed',slow:'Low speed',fast:'High speed',
 dance1:'Short dance',dance2:'Long dance',bow:'Bow',
 rollL:'Tilt left',rollR:'Tilt right',center:'Center body',
 freeavoid:'Avoid obstacles',static:'Regular walk',economic:'Power saving',
 autoread:'Check auto recovery',autoon:'Auto recovery',getstate:'Check Sport mode',
 jump:'Jump forward',follow:'Follow leash',bound:'Bounding gait'
}
const groups={
 up:'Stand and lie down',sit:'Sitting',recover:'Ground only',
 free:'Walking',slow:'Settings',
 hello:'Short movements',dance1:'Dances',
 pose:'Starting position',rollL:'Tilt',yawL:'Body rotation',
 static:'Other gaits',continuous:'Stationary',
 remote:'Remote control',autoread:'After a fall',getstate:'Information',
 jump:'Jumps and acrobatics',bound:'Special modes',freeavoidOff:'Return to Free Walk'
}
const notes={
 up:'Stands on all four legs and locks the joints.',
 down:'Bends its legs from standing and lowers to the ground.',
 balance:'Stands and balances. AI mode may revert to Free Walk.',
 sit:'Lowers its rear while keeping both front legs straight. Requires level ground.',
 rise:'Returns to all fours. The Go2 must report that it is seated.',
 recover:'Gets up in AI mode. Only use on level ground with the Go2 lying down and never upside down.',
 damp:'Motors stop supporting the body. Only use when the Go2 is already lying down.',
 speed:'Reads the speed setting. A stationary Go2 may report −1.',
 avoid:'Requests AI obstacle avoidance. Check that it is active on the Go2.',
 hello:'Raises one front paw and waves for about 5 seconds.',
 stretch:'Extends the legs and stretches for about 7 seconds.',
 heart:'Draws a heart with one front paw.',
 dance1:'Dances for about 18 seconds. Keep the surrounding area clear.',
 dance2:'Dances for about 40 seconds. May continue after the Mac stops waiting for a response.',
 pose:'Enables controls to tilt or rotate the body in place. Press Stop to exit.',
 center:'Levels the body and centers the head while staying in pose mode.',
 free:'Uses the standard AI walking gait.',
 freeavoid:'Requests obstacle avoidance while walking. Requires LiDAR and compatible firmware.',
 stairs:'Raises the feet higher with each step. Only try on clear, level ground.',
 economic:'Uses a gait designed to conserve battery power.',
 remote:'Restores manual control. Keep the remote sticks centered.',
 autoread:'Checks whether the Go2 can get up automatically after a fall.',
 getstate:'Reads Sport status. If no data arrives, check Diagnostics.'
}
const tilt={
 rollL:'Lower the left side',rollR:'Lower the right side',
 noseUp:'Raise the head',noseDown:'Lower the head',
 yawL:'Turn the body left',yawR:'Turn the body right'
}
const arrows={
 rollL:['lower','left'],rollR:['lower','right'],
 noseUp:['up','muzzle'],noseDown:['lower','muzzle'],
 yawL:['turnL','left'],yawR:['turnR','right']
}
const pictures={
 up:'stand',recover:'rise',damp:'down',free:'walk',drive:'walk',freeavoid:'obstacle',stairs:'step',slow:'walk',fast:'trot',speed:'walk',avoid:'walk',
 pose:'front',center:'front',static:'walk',economic:'walk',cross:'step',continuous:'step',still:'stand',
 autoon:'rise',autoread:'rise',autooff:'down',remote:'stand',getstate:'front',
 pounce:'happy',flip:'jump',backflip:'jump',leftflip:'jump',bound:'jump',freejump:'jump',follow:'walk',rage:'trot'
}
const hints={hello:'5 s',stretch:'7 s',dance1:'18 s',dance2:'40 s'}
export function example(c,paired=false){
 const key=c.key,exit=key.endsWith('Off')
 const title=names[key]||c.title
 const picture=exit?'walk':pictures[key]||key
 let note=exit?'Exits the selected mode and requests Free Walk.':notes[key]||c.note
 if(tilt[key])note=tilt[key]+' by about 4.6°. Resets other tilt and rotation settings.'
 if(paired&&key==='slow')note='Select the AI speed level. Mac driving keys retain their preset speeds.'
 const caption=key.startsWith('roll')||key.startsWith('yaw')?'3D example · Rear view':'3D example'
 return {title,note,picture,caption,arrow:arrows[key],section:groups[key],hint:hints[key]}
}
