export type Parts={statement:boolean;tests:boolean;programs?:boolean}
export type Progress={stage:string;requests:number;elapsed:number;count?:number;total?:number;cancelable:boolean}

export class ImportProgress {
  private controller=new AbortController()
  readonly signal=this.controller.signal
  private started=performance.now()
  private stage='Подключение'
  private requests=0
  private count?:number
  private total?:number
  private cancelable=true
  constructor(private send:(value:Progress)=>void){}
  cancel(){
    if(this.cancelable) this.controller.abort(Error('Загрузка отменена.'))
  }
  check(){this.signal.throwIfAborted()}
  waiting(ms:number){
    const stage=this.stage
    this.step('Лимит Polygon (429) · ожидание '+Math.ceil(ms/1000)+' с')
    return ()=>this.step(stage)
  }
  request(){this.check();this.requests++;this.publish()}
  step(stage:string,count=this.count,total=this.total){
    this.check()
    this.stage=stage
    this.count=count
    this.total=total
    this.publish()
  }
  // From here the operation must either finish or roll back the file transaction.
  installing(){this.cancelable=false;this.step('Сохранение в папку')}
  private publish(){
    this.send({stage:this.stage,requests:this.requests,elapsed:this.elapsed,count:this.count,total:this.total,cancelable:this.cancelable})
  }
  private get elapsed(){return Math.round(performance.now()-this.started)}
  summary(){return 'Запросов к API: '+this.requests+' · '+(this.elapsed/1000).toFixed(1)+' с.'}
}
