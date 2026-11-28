import json,sys
r=json.load(open(sys.argv[1]))
f=r['first']; print('first',{k:f[k] for k in ('ms','reads','bytes','longTaskMs')}, f['readDetail'])
for k in ('switchBig','switchControl'): print(k,[(x['ms'] and round(x['ms']),x['reads'],x['bytes'],x['longTaskMs']) for x in r[k]])
print('reload', {k:v for k,v in r['reload'].items() if k!='open'}, round(r['reload']['open']['ms'] or -1))
print(r['console'])
