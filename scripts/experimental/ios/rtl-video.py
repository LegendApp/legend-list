"""Score recorded horizontal rows in List QA, sampled at 10 Hz on the 402 x 874 pt simulator."""
import subprocess
import sys

path = sys.argv[1]
cmd = ['ffmpeg','-v','error','-threads','2','-i',path,'-vf','fps=10,scale=402:874,crop=200:60:110:78',
       '-pix_fmt','rgb24','-f','rawvideo','-']
def magenta(frame,y):
    stripe = frame[y*600:(y+1)*600]
    return sum(r>180 and g<100 and b>180 for r,g,b in zip(*[iter(stripe)]*3))/200

with subprocess.Popen(cmd,stdout=subprocess.PIPE) as p:
    samples=[]
    while frame:=p.stdout.read(36000):
        assert len(frame)==36000
        # 60 point horizontal host with 50 point rows. The final ten points are magenta.
        samples.append((magenta(frame,55), magenta(frame,24)))
    assert p.wait()==0
runs=[]
for i,(bottom,mid) in enumerate(samples):
    if bottom < .95: continue
    if not runs or i>runs[-1][-1]+2:
        runs.append([])
    runs[-1].append(i)
runs=[r for r in runs if len(r)>5]
print('horizontal intervals',[(r[0]/10,r[-1]/10,len(r)) for r in runs])
assert 1<=len(runs)<=2
if len(runs)==1:
    a=runs[0]
    # Identical scheduled waits per arm. Drop the first and last 0.3s in each half.
    runs=[a[:len(a)//2],a[len(a)//2:]]
failures=[]
for name,indices in zip(('sync','rewrite'),runs):
    assert len(indices)>=20
    times=[i/10 for i in indices[3:-3] if samples[i][1]>.1]
    print(name,'blank samples',len(times),'of',len(indices)-6,'at',times)
    if times: failures.append(name)
if failures:
    sys.exit('Missing horizontal rows on '+', '.join(failures))
