const effortLabels:Record<string,string>={none:"关闭",minimal:"最低",low:"低",medium:"中",high:"高",xhigh:"极高",max:"最高",ultra:"超高"};
export const effortLabel=(value:string)=>effortLabels[value]||value;
