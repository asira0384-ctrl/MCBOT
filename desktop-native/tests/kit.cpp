#include "../kit-layout.h"
#include <cassert>
int main(){
 KitStudio::Layout a;using J=KitStudio::Json;
 J x={{"id","arrow@25"},{"count",64}},y={{"id","arrow@24"},{"count",1}};
 a.pick(x,false);a.click(4);a.pick(y,false);a.click(4);assert(a.held==x);a.click(8);
 assert(a.slots[4]==y&&a.slots[8]==x);a.click(4,true);assert(a.slots[4].is_null());a.back();assert(a.slots[4]==y);
 a.click(4);a.click(40);assert(a.slots[40]==y);
 for(int i=0;i<36;i++)if(i!=8){assert(a.pick(y,true));assert(a.slots[i]==y);}
 assert(!a.pick(y,true));assert(a.slots[36].is_null());
 a.pick(x,false);a.click(36);assert(a.slots[36]==x);
}
