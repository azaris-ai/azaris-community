// Docker for a Mac that has none: a small Linux VM of this app's own, run by the
// Lima that the official Apple silicon build already carries (build-host.mjs).
// It needs no installer, password or setting. The Docker programs are in the VM,
// so the Mac needs none, and no folder of the Mac is shared with it.
'use strict'
const {execFile, spawn} = require('node:child_process')
const {existsSync, mkdirSync, rmSync, writeFileSync} = require('node:fs')
const os = require('node:os')
const {join} = require('node:path')
const {promisify} = require('node:util')
const exec = promisify(execFile)

const name = 'vm'
// Ubuntu with Docker, as published for Colima. A new one only reaches new VMs.
const image = 'https://github.com/abiosoft/colima-core/releases/download/v0.10.4/ubuntu-24.04-minimal-cloudimg-arm64-docker.raw.gz'
const imageSHA256 = '1fc0354f4f99734ce3886628cc7af8b0437c1a1d391b126bd09cba0df35ee53f'
// The workspace and its WhatsApp callback. Nothing else in the VM reaches the Mac.
const forwarded = [3212, 3213]

const gigabyte = 2**30
// macOS gives the VM memory as it uses it.
const sizeFor = (memory, cpus) => ({memory:Math.max(4,Math.min(8,Math.floor(memory/gigabyte/3))), cpus:Math.max(2,Math.min(8,cpus-2))})

// JSON is YAML. The script runs at each boot, before anything needs the network:
// the image has no resolver, and without one each sign-in waits two minutes.
const template = ({memory, cpus}) => JSON.stringify({
  vmType:'vz', arch:'aarch64', cpus, memory:memory+'GiB', disk:'100GiB',
  images:[{location:image, arch:'aarch64', digest:'sha256:'+imageSHA256}],
  mounts:[], containerd:{system:false, user:false},
  ssh:{loadDotSSHPubKeys:false, forwardAgent:false},
  // The agents' firewall looks these up to refuse the Mac (computer_guest_linux.go).
  hostResolver:{hosts:{'host.docker.internal':'host.lima.internal','gateway.docker.internal':'host.lima.internal'}},
  portForwards:[
    ...forwarded.map(port => ({guestIP:'127.0.0.1', guestPort:port, hostIP:'127.0.0.1', hostPort:port})),
    ...['127.0.0.1','0.0.0.0'].map(guestIP => ({guestIP, guestIPMustBeZero:false, guestPortRange:[1,65535], proto:'any', ignore:true})),
  ],
  provision:[{mode:'boot', script:`#!/bin/sh
mkdir -p /run/systemd/resolve
echo 'nameserver 192.168.5.2' > /run/systemd/resolve/stub-resolv.conf
grep -q 'lima-${name}$' /etc/hosts || echo '127.0.1.1 lima-${name}' >> /etc/hosts
sed -i '/pam_systemd/d' /etc/pam.d/common-session
# Lima would install rsync from the internet. Nothing here uses it.
[ -e /usr/bin/rsync ] || ln -s /bin/false /usr/bin/rsync
`}],
},null,2)

/** The limactl this app carries, or null where it can't run a VM. */
function bundledLima({packaged, resourcesPath, platform = process.platform, arch = process.arch, release = os.release(), exists = existsSync}) {
  // Darwin 22 is macOS 13, the first whose VMs start this way.
  if (platform !== 'darwin' || arch !== 'arm64' || parseInt(release) < 22) return null
  const file = join(packaged ? join(resourcesPath,'host') : join(__dirname,'dist-host/arm64'),'lima/bin/limactl')
  return exists(file) ? file : null
}

function createVM({limactl, home, run = exec}) {
  // Lima keeps its download under HOME. Here it can go once the VM has its disk.
  // The _ keeps Lima from taking the folder for a VM.
  const downloads = join(home,'_home')
  const env = {LIMA_HOME:home, HOME:downloads, PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}
  for (const key of ['USER','LOGNAME','TMPDIR','LANG']) if (process.env[key]) env[key] = process.env[key]
  const options = {env, windowsHide:true}
  const lima = (args, timeout) => run(limactl,args,{...options,timeout})
  const exists = () => existsSync(join(home,name,'lima.yaml'))
  const status = async () => (await lima(['list','--format','{{.Status}}',name],15000)).stdout.trim()
  const folder = source => '/run/azaris/'+source
  let brought = null

  // What to run on the Mac for a Docker command in the VM. Only what Docker
  // reads there goes along, never the Mac's own variables.
  function command(args, given = {}) {
    const pass = ['COMPOSE_DISABLE_ENV_FILE','AZARIS_HOST_SYSTEM','AZARIS_COMPUTER_ALLOW','DO_NOT_TRACK','BUILDKIT_PROGRESS']
      .filter(key => given.env?.[key]).map(key => key+'='+given.env[key])
    return {cmd:limactl, args:['shell','--workdir='+(given.cwd && brought ? folder(brought) : '/'),name,'sudo','env',...pass,'docker',...args],
      options:{...given, cwd:undefined, env}}
  }

  /** Makes the VM if there is none, and starts it. watch is runtime.cjs' runWatched. */
  async function start(watch, {signal, report} = {}) {
    const failure = 'Azaris couldn’t start its Linux system. Check your internet connection and free disk space, then try again.'
    mkdirSync(downloads,{recursive:true, mode:0o700})
    // One whose Mac lost power, or whose setup was canceled halfway.
    if (exists() && !['Running','Stopped'].includes(await status().catch(() => ''))) await lima(['stop','--force',name],60000).catch(() => {})
    const args = ['start','--tty=false','--timeout=5m']
    if (exists()) args.push(name)
    else {
      const file = join(home,'template.yaml')
      writeFileSync(file,template(sizeFor(os.totalmem(),os.cpus().length)))
      args.push('--name='+name,file)
    }
    await watch(limactl,args,options,{signal, report, failure})
    // Returns once Docker answers.
    await watch(limactl,['shell','--workdir=/',name,'sudo','systemctl','start','docker'],options,{signal, failure})
    rmSync(join(downloads,'Library/Caches/lima'),{recursive:true, force:true})
  }

  /** Puts the files Docker builds from in the VM. They go when it restarts. */
  async function bring(runtime, source) {
    const to = folder(source)
    const there = await lima(['shell','--workdir=/',name,'test','-d',to],15000).then(() => true,() => false)
    if (!there) await new Promise((resolve,reject) => {
      const failed = () => reject(Error('Azaris couldn’t copy its files into its Linux system. Try again.'))
      const pack = spawn('/usr/bin/tar',['--no-xattrs','--no-mac-metadata','-cf','-','-C',runtime,'.'],{stdio:['ignore','pipe','ignore']})
      const half = to+'.'+process.pid+'.'+Date.now()
      const unpack = spawn(limactl,['shell','--workdir=/',name,'sudo','sh','-c',
        `mkdir -p ${half} && tar --no-same-owner -xf - -C ${half} && mv -T ${half} ${to}`],{...options,stdio:['pipe','ignore','ignore']})
      let packed = false
      pack.once('error',failed)
      pack.once('close',code => { packed = code === 0; if (!packed) unpack.kill() })
      unpack.once('error',failed)
      unpack.stdin.on('error',() => {}) // Its exit code says it.
      unpack.once('close',code => code === 0 && packed ? resolve() : failed())
      pack.stdout.pipe(unpack.stdin)
    })
    brought = source
  }

  return {exists, command, start, bring, running:async () => exists() && await status().catch(() => '') === 'Running',
    stop:() => lima(['stop',name],90000)}
}

module.exports = {bundledLima, createVM, sizeFor, template, forwarded}
