'use strict';

const {Worker,parentPort,workerData}=require('node:worker_threads');
const {inspect_buffer}=require('./liveSourceGraph');
const {direct_includes}=require('./sourceHeaderDiscovery');
const {index_object_file}=require('./source_object_index');

// Only plain source data crosses the thread boundary. URI authorization,
// unsaved editor contents and persistent cache access stay with the host.
function parse_file({path,text,graph}) {
  if (!graph) {
    graph=inspect_buffer(path,text,{unlimited:true}).graph;
    if (!graph) return;
    graph.includes=direct_includes(text);
  }
  return {...graph,object_index:index_object_file(text,graph,path)};
}

const task='zephyr-view:source-index';
if (parentPort && workerData===task) {
  parentPort.on('message',input=>{
    try {parentPort.postMessage({graph:parse_file(input)});}
    catch (error) {parentPort.postMessage({error});}
  });
}

class StudioIndexWorker {
  constructor(idleMs=10000) {
    this.idleMs=idleMs;
    this.queue=Promise.resolve();
  }

  // A scan can overlap disk reads. Send one file at a time so superseded
  // revisions can drop queued work before copying any source to the worker.
  index(input,current=()=>true) {
    const result=this.queue.then(()=>this.run(input,current));
    this.queue=result.then(()=>{},()=>{});
    return result;
  }

  start() {
    const worker=new Worker(__filename,{workerData:task,execArgv:[]});
    this.worker=worker;
    worker.on('message',result=>{
      if (this.worker===worker) this.complete?.(result);
    });
    for (const event of ['error','messageerror','exit']) worker.once(event,()=>this.release(worker));
    return worker;
  }

  release(worker) {
    if (!worker || this.worker!==worker) return;
    this.worker=undefined;
    clearTimeout(this.timer);
    this.complete?.();
    worker.terminate().catch(()=>{});
  }

  async run(input,current) {
    if (this.disposed || !current()) return;
    if (this.unavailable) return parse_file(input);
    clearTimeout(this.timer);
    let result;
    try {
      const worker=this.worker || this.start();
      worker.ref();
      result=await new Promise(resolve=>{
        this.complete=resolve;
        worker.postMessage(input);
      });
    } catch {
      this.release(this.worker);
    } finally {
      this.complete=undefined;
      const worker=this.worker;
      if (worker) {
        worker.unref();
        this.timer=setTimeout(()=>this.release(worker),this.idleMs).unref();
      }
    }
    if (this.disposed || !current()) return;
    // A malformed source is a per-file result. Only a transport or startup
    // failure should switch this session back to the in-process parser.
    if (!result) {
      this.unavailable=true;
      return parse_file(input);
    }
    if (result.error) throw result.error;
    return result.graph;
  }

  dispose() {
    this.disposed=true;
    this.release(this.worker);
  }
}

module.exports={StudioIndexWorker};
